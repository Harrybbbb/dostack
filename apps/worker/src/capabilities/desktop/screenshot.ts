import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { defineTool, ToolError } from "../types";
import { assertRealInside, homePath, kind, safeDisplay } from "./files";

const run = promisify(execFile);

/**
 * Screenshots on a Mac (ADR 0017 amendment): of an app's window or the whole screen, saved as a new PNG in
 * the home folder (the Desktop by default, named like macOS names its own). `local`, like creating a file:
 * it never overwrites anything and only adds a file, so it runs without asking. Uses macOS's own
 * `screencapture` (silent) and finds the window through CoreGraphics; neither needs Accessibility. It does
 * need Screen Recording permission for the app that started DoStack's worker or runner, which it checks
 * first, so people are told exactly what to allow instead of getting an empty picture.
 */

/** JavaScript for Automation: may this process capture the screen, and which window is the app's front one. */
const WINDOW_SCRIPT = `
ObjC.import("CoreGraphics");
ObjC.bindFunction("CGPreflightScreenCaptureAccess", ["bool", []]);
ObjC.bindFunction("CGRequestScreenCaptureAccess", ["bool", []]);
function run(argv) {
  var app = (argv[0] || "").toLowerCase();
  var allowed = $.CGPreflightScreenCaptureAccess();
  // Not allowed yet: ask, like any Mac app. macOS shows its own prompt and lists the app under Screen &
  // System Audio Recording (an app that never asked isn't listed, so people couldn't find it to turn on).
  if (!allowed) $.CGRequestScreenCaptureAccess();
  var windows = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(
    $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID))) || [];
  var match = app ? windows.filter(function (w) {
    return w.kCGWindowLayer === 0 && String(w.kCGWindowOwnerName).toLowerCase() === app &&
      w.kCGWindowBounds.Width > 80 && w.kCGWindowBounds.Height > 80;
  })[0] : null;
  return JSON.stringify({ allowed: allowed, window: match ? match.kCGWindowNumber : null,
    owner: match ? String(match.kCGWindowOwnerName) : null });
}`;

const probeSchema = z.object({
  allowed: z.boolean(),
  window: z.number().int().nullable(),
  owner: z.string().nullable(),
});

async function probe(app: string | undefined, signal: AbortSignal) {
  const { stdout } = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", WINDOW_SCRIPT, app ?? ""], {
    signal,
    timeout: 10_000,
  });
  return probeSchema.parse(JSON.parse(stdout.trim()));
}

/** The app macOS asks permissions of for this process: the nearest `.app` it was started from. */
export async function responsibleApp(pid = process.pid): Promise<string | null> {
  let current = pid;
  for (let depth = 0; depth < 20 && current > 1; depth++) {
    const { stdout } = await run("/bin/ps", ["-o", "ppid=,comm=", "-p", String(current)]).catch(() => ({ stdout: "" }));
    const [ppid, ...command] = stdout.trim().split(/\s+/);
    const path = command.join(" ");
    const app = /\/([^/]+)\.app\/Contents\/MacOS\//.exec(path);
    if (app) return app[1]!;
    current = Number(ppid);
    if (!Number.isInteger(current)) return null;
  }
  return null;
}

function defaultName(app: string | undefined, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
  return `Screenshot${app ? ` ${app}` : ""} ${date} at ${time}.png`;
}

/** A path that doesn't exist yet: "name.png", else "name 2.png", "name 3.png"… */
async function freePath(absolute: string): Promise<string> {
  const extension = extname(absolute) || ".png";
  const stem = join(dirname(absolute), basename(absolute, extname(absolute)));
  for (let n = 1; n < 100; n++) {
    const candidate = n === 1 ? `${stem}${extension}` : `${stem} ${n}${extension}`;
    if (!(await kind(candidate))) return candidate;
  }
  throw new ToolError("Couldn't find a free name for the screenshot.");
}

const appName = z
  .string()
  .trim()
  .max(60)
  .refine((name) => /^[\p{L}\p{N} .&'()+-]{1,60}$/u.test(name), "Use the app's name as it appears in Applications.");

export const takeScreenshot = defineTool({
  name: "take_screenshot",
  description:
    'Take a screenshot and save it as a PNG: of an app\'s window (`app`, e.g. "Notes"; it is brought to the front first) or of the whole screen (no `app`). Saved on the Desktop unless `path` says where (a folder or a .png inside the home folder). Runs right away, never overwrites. Use this for any screenshot; never press screenshot shortcuts with scripts.',
  schema: z.object({
    app: appName.optional(),
    path: z.string().trim().min(1).max(500).optional(),
  }),
  effect: "local",
  describe: ({ app, path }) => {
    const where = path ? safeDisplay(path) : "the Desktop";
    return {
      summary: `Take a screenshot of ${app ?? "the screen"} and save it to ${where}`,
      details: { ...(app && { app }), folder: where },
    };
  },
  execute: async ({ app, path }, { signal }) => {
    // Where it goes: a .png path, a folder, or the Desktop; inside home, never over an existing file.
    const home = homedir();
    let target = homePath(path ?? "~/Desktop", home, { allowHome: true });
    await assertRealInside(target.absolute);
    if (extname(target.absolute).toLowerCase() !== ".png") {
      if ((await kind(target.absolute)) === "file") throw new ToolError(`${target.display} is a file, not a folder.`);
      target = { absolute: join(target.absolute, defaultName(app)), display: `${target.display}/${defaultName(app)}` };
    }
    if (!(await kind(dirname(target.absolute)))) {
      throw new ToolError(`The folder for ${target.display} doesn't exist. Create it first, or save to the Desktop.`);
    }
    const file = await freePath(target.absolute);
    const shown = join(dirname(target.display), basename(file));

    let found = await probe(app, signal);
    if (!found.allowed) {
      const owner = (await responsibleApp()) ?? "the app that runs DoStack's worker";
      throw new ToolError(
        `macOS hasn't allowed ${owner} to record the screen. macOS just asked about it: allow it in System Settings › Privacy & Security › Screen & System Audio Recording (turn on ${owner}; if it isn't listed, add it with +), then quit and reopen ${owner} and try again.`,
      );
    }
    if (app && found.window === null) {
      // Not on screen: bring it forward (Launch Services, no extra permission), then look again.
      await run("/usr/bin/open", ["-a", app], { signal, timeout: 15_000 }).catch(() => {
        throw new ToolError(`Couldn't open ${app}. Is it installed?`);
      });
      for (let attempt = 0; attempt < 10 && found.window === null; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        found = await probe(app, signal);
      }
      if (found.window === null) throw new ToolError(`${app} has no window open to capture.`);
    }
    // -x: no sound; -o: no window shadow; -l: that window only (or, without it, the main screen: -m).
    const args = found.window !== null ? ["-x", "-o", "-l", String(found.window), file] : ["-x", "-m", file];
    try {
      await run("/usr/sbin/screencapture", args, { signal, timeout: 20_000 });
    } catch {
      throw new ToolError("macOS couldn't take the screenshot.");
    }
    const saved = await stat(file).catch(() => null);
    if (!saved || saved.size === 0) throw new ToolError("macOS didn't save the screenshot.");
    return `Saved a screenshot of ${found.owner ?? "the screen"} to ${shown}.`;
  },
});
