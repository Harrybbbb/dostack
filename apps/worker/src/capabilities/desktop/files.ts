import { spawn } from "node:child_process";
import { mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { defineTool, type Tool, ToolError } from "../types";

/**
 * Files and folders in the person's home folder (ADR 0008 `local`: they only add or open things). Rules,
 * mirrored by the Python runner:
 * - only inside the home folder, after following symlinks;
 * - never hidden folders (".ssh", ".config", …), ~/Library (Mac) or ~/AppData (Windows), where settings and
 *   credentials live;
 * - creating a file never overwrites one; nothing here deletes or edits existing files.
 */
export const MAX_FILE_BYTES = 200_000;

export interface HomePath {
  absolute: string;
  /** "~/Desktop/portfolio", for people to read. */
  display: string;
}

/**
 * Resolves "~/Desktop/x", "Desktop/x" or "/Users/me/Desktop/x" inside `home`, or throws a ToolError.
 * `allowHome`: the home folder itself is fine too (looking around, never changing it).
 */
export function homePath(input: string, home = homedir(), options: { allowHome?: boolean } = {}): HomePath {
  const raw = input.trim();
  if (!raw) throw new ToolError("Say which file or folder.");
  const expanded = raw === "~" ? home : /^~[/\\]/.test(raw) ? join(home, raw.slice(2)) : raw;
  const absolute = resolve(isAbsolute(expanded) ? expanded : join(home, expanded));
  const rel = relative(home, absolute);
  if (rel === "" && options.allowHome) return { absolute, display: "~" };
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new ToolError("DoStack only works with files inside your home folder (for example ~/Desktop).");
  }
  const parts = rel.split(sep);
  if (parts.some((part) => part.startsWith("."))) {
    throw new ToolError("DoStack doesn't touch hidden files or folders, where settings and keys are kept.");
  }
  const top = parts[0]!.toLowerCase();
  if (top === "library" || top === "appdata") {
    throw new ToolError(`DoStack doesn't touch ~/${parts[0]}, where app settings are kept.`);
  }
  return { absolute, display: `~/${parts.join("/")}` };
}

/** The nearest existing ancestor must really be inside home (a symlink can't lead elsewhere). */
export async function assertRealInside(path: string, home = homedir()): Promise<void> {
  let current = path;
  for (;;) {
    const real = await realpath(current).catch(() => null);
    if (real) {
      const realHome = await realpath(home).catch(() => home);
      const rel = relative(realHome, real);
      if (rel.startsWith("..") || isAbsolute(rel)) {
        throw new ToolError("That location leads outside your home folder, so DoStack won't use it.");
      }
      return;
    }
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

export async function kind(path: string): Promise<"file" | "folder" | null> {
  const info = await stat(path).catch(() => null);
  return info ? (info.isDirectory() ? "folder" : "file") : null;
}

export const pathSchema = z.string().trim().min(1).max(500);
// Checked with refine, not .regex(): tool schemas go to the model as JSON Schema, and OpenAI rejects
// Unicode classes such as \p{L} in `pattern` (which would fail every request using these tools).
const appName = z
  .string()
  .trim()
  .max(60)
  .refine(
    (name) => /^[\p{L}\p{N} .&'()+-]{1,60}$/u.test(name),
    "Use the app's name as it appears in Applications or the Start menu.",
  );

export const createFolder = defineTool({
  name: "create_folder",
  description:
    'Create a folder (and any missing parents) inside the home folder, e.g. "~/Desktop/portfolio". Does nothing if it already exists.',
  schema: z.object({ path: pathSchema }),
  effect: "local",
  describe: ({ path }) => {
    const shown = safeDisplay(path);
    return { summary: `Create the folder ${shown}`, details: { folder: shown } };
  },
  execute: async ({ path }) => {
    const target = homePath(path);
    await assertRealInside(target.absolute);
    const existing = await kind(target.absolute);
    if (existing === "folder") return `The folder ${target.display} already exists.`;
    if (existing === "file") throw new ToolError(`${target.display} is a file, not a folder.`);
    await mkdir(target.absolute, { recursive: true });
    return `Created the folder ${target.display}.`;
  },
});

export const createFile = defineTool({
  name: "create_file",
  description:
    'Create a new text file with the given content inside the home folder, e.g. "~/Desktop/portfolio/index.html". Missing folders are created. Never overwrites: fails if the file exists.',
  schema: z.object({ path: pathSchema, content: z.string().max(MAX_FILE_BYTES).default("") }),
  effect: "local",
  describe: ({ path }) => {
    const shown = safeDisplay(path);
    return { summary: `Create the file ${shown}`, details: { file: shown } };
  },
  execute: async ({ path, content }) => {
    const target = homePath(path);
    await assertRealInside(target.absolute);
    if (await kind(target.absolute)) {
      throw new ToolError(`${target.display} already exists. DoStack never overwrites files; pick another name.`);
    }
    await mkdir(dirname(target.absolute), { recursive: true });
    try {
      await writeFile(target.absolute, content, { flag: "wx" });
    } catch {
      throw new ToolError(`Couldn't create ${target.display}.`);
    }
    return `Created ${target.display} (${Buffer.byteLength(content)} bytes).`;
  },
});

/** Opens an absolute path (inside home, already checked), in `app` or its default app. Throws a ToolError. */
export type PathOpener = (absolute: string, app: string | undefined, signal: AbortSignal) => Promise<void>;

/** macOS: `open` with argv (no shell), so the path and app name can't become commands. */
export const openWithMac: PathOpener = (absolute, app, signal) =>
  new Promise<void>((done, fail) => {
    const child = spawn("open", app ? ["-a", app, absolute] : [absolute], { stdio: "ignore", signal });
    child.on("error", () => fail(new ToolError("Couldn't open it.")));
    child.on("close", (code) =>
      code === 0
        ? done()
        : fail(new ToolError(app ? `Couldn't open it in ${app}. Is the app installed?` : "Couldn't open it.")),
    );
  });

export function openInAppTool(open: PathOpener, examples: string): Tool<never> {
  return defineTool({
    name: "open_in_app",
    description: `Open an existing file or folder inside the home folder, in a specific app (e.g. ${examples}) or its default app.`,
    schema: z.object({ path: pathSchema, app: appName.optional() }),
    effect: "local",
    describe: ({ path, app }) => {
      const shown = safeDisplay(path);
      return { summary: `Open ${shown}${app ? ` in ${app}` : ""}`, details: { file: shown, ...(app && { app }) } };
    },
    execute: async ({ path, app }, { signal }) => {
      const target = homePath(path);
      await assertRealInside(target.absolute);
      if (!(await kind(target.absolute))) throw new ToolError(`${target.display} doesn't exist.`);
      await open(target.absolute, app, signal);
      return `Opened ${target.display}${app ? ` in ${app}` : ""}.`;
    },
  });
}

/** For summaries: the readable path, or the raw input when it isn't a valid one (the call will then fail). */
export function safeDisplay(path: string): string {
  try {
    return homePath(path, homedir(), { allowHome: true }).display;
  } catch {
    return path.trim().slice(0, 120);
  }
}
