import { z } from "zod";
import { type CapabilityDefinition, defineTool, type Tool, ToolError, truncate } from "../types";
import { findFiles, listFolder, moveToTrash, readFile } from "./browse";
import { takeScreenshot } from "./screenshot";
import { createFile, createFolder, openInAppTool, openWithMac, type PathOpener } from "./files";
import { runAppleScript } from "./osascript";
import { type DesktopPlatform, desktopPlatform, LOCAL_DESKTOP } from "./platform";
import { MAX_SCRIPT_LENGTH, runPowerShellScript, runWindowsAction } from "./powershell";

const LIST_LIMIT = 50;

/** Converts plain text to the minimal HTML Notes expects, escaping markup. */
export function noteHtml(title: string, body: string): string {
  const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const paragraphs = body.split(/\n/).map((line) => `<div>${escape(line) || "<br>"}</div>`);
  return `<div><h1>${escape(title)}</h1></div>${paragraphs.join("")}`;
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(div|p|h\d|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const run = (script: string, args: string[], signal: AbortSignal) => runAppleScript(script, args, { signal });

/**
 * How one kind of desktop does the actions both have (ADR 0015): AppleScript on a Mac, windows.ps1 on Windows.
 * The tools on top of it are the same, so the model, the fast path and runners see the same names.
 */
interface DesktopHost {
  /** "Mac" / "Windows PC", in descriptions the model reads. */
  machine: string;
  browsers: readonly [string, ...string[]];
  listRunningApps(signal: AbortSignal): Promise<string>;
  /** Opens or focuses the app; resolves to its name as opened (Windows may map "Notes" to Sticky Notes). */
  openApp(name: string, signal: AbortSignal): Promise<string>;
  /** "muted", or the volume in percent after the change. */
  volume(change: string, amount: number, signal: AbortSignal): Promise<string>;
  openUrl(url: string, browser: string, signal: AbortSignal): Promise<void>;
  openPath: PathOpener;
}

const listRunningAppsTool = (host: DesktopHost) =>
  defineTool({
    name: "list_running_apps",
    description: `List the apps currently open on the ${host.machine} (visible apps only).`,
    schema: z.object({}),
    effect: "read",
    describe: () => ({ summary: "Check which apps are open", details: {} }),
    execute: async (_args, { signal }) => (await host.listRunningApps(signal)) || "No apps with open windows.",
  });

const openAppTool = (host: DesktopHost, examples: string) =>
  defineTool({
    name: "open_app",
    description: `Open (or bring to the front) an app on the ${host.machine} by its name, e.g. ${examples}.`,
    schema: z.object({ name: z.string().trim().min(1).max(100) }),
    effect: "local",
    describe: ({ name }) => ({ summary: `Open ${name}`, details: { app: name } }),
    execute: async ({ name }, { signal }) => {
      const opened = (await host.openApp(name, signal)).trim() || name;
      return `${opened} is open.`;
    },
  });

/** Shared with the Python runner (runner/tools.py): reports the volume after the change, so results are real. */
export const VOLUME_SCRIPT = `on run argv
  set mode to item 1 of argv
  set amount to (item 2 of argv) as integer
  if mode is "mute" then
    set volume with output muted
    return "muted"
  end if
  if mode is "unmute" then
    set volume without output muted
  else
    set current to output volume of (get volume settings)
    if mode is "set" then
      set target to amount
    else if mode is "louder" then
      set target to current + amount
    else
      set target to current - amount
    end if
    if target > 100 then set target to 100
    if target < 0 then set target to 0
    set volume output volume target
    if target > 0 then set volume without output muted
  end if
  return (output volume of (get volume settings)) as text
end run`;

const VOLUME_SUMMARY = {
  set: (percent: number) => `Set the volume to ${percent}%`,
  louder: () => "Turn the volume up",
  quieter: () => "Turn the volume down",
  mute: () => "Mute the sound",
  unmute: () => "Unmute the sound",
} as const;

const setVolumeTool = (host: DesktopHost) =>
  defineTool({
    name: "set_volume",
    description: `Change the ${host.machine}'s sound volume: "set" to a percent (0–100), "louder" / "quieter" by a percent (default 10), or "mute" / "unmute".`,
    schema: z
      .object({
        change: z.enum(["set", "louder", "quieter", "mute", "unmute"]),
        percent: z.number().int().min(0).max(100).optional(),
      })
      .refine((args) => args.change !== "set" || args.percent !== undefined, "Say which percent to set."),
    effect: "local",
    describe: ({ change, percent }) => ({
      summary: VOLUME_SUMMARY[change](percent ?? 0),
      details: { volume: change === "set" ? `${percent}%` : change },
    }),
    execute: async ({ change, percent }, { signal }) => {
      const amount = change === "set" ? (percent ?? 0) : (percent ?? 10);
      const result = (await host.volume(change, amount, signal)).trim();
      if (result === "muted") return "The sound is muted.";
      return /^\d+$/.test(result) ? `The volume is now ${result}%.` : "Changed the volume.";
    },
  });

const listNotes = defineTool({
  name: "list_notes",
  description: `List note titles in Apple Notes, newest first (at most ${LIST_LIMIT}). Optionally filter by text in the title.`,
  schema: z.object({ query: z.string().trim().max(100).optional() }),
  effect: "read",
  describe: ({ query }) => ({
    summary: query ? `Search your notes for “${query}”` : "Look through your notes",
    details: query ? { search: query } : {},
  }),
  execute: async ({ query }, { signal }) => {
    const output = await run(
      `on run argv
        set q to item 1 of argv
        set out to {}
        tell application "Notes"
          set found to (every note whose name contains q)
          repeat with n in found
            set end of out to (name of n) & " — modified " & ((modification date of n) as string)
            if (count of out) ≥ ${LIST_LIMIT} then exit repeat
          end repeat
        end tell
        set AppleScript's text item delimiters to linefeed
        return out as text
      end run`,
      [query ?? ""],
      signal,
    );
    return output || "No notes found.";
  },
});

const readNote = defineTool({
  name: "read_note",
  description: "Read the text of an Apple Notes note by its exact title.",
  schema: z.object({ title: z.string().trim().min(1).max(200) }),
  effect: "read",
  describe: ({ title }) => ({ summary: `Read the note “${title}”`, details: { title } }),
  execute: async ({ title }, { signal }) => {
    const html = await run(
      `on run argv\n tell application "Notes" to get body of first note whose name is (item 1 of argv)\nend run`,
      [title],
      signal,
    );
    return truncate(stripHtml(html));
  },
});

const createNote = defineTool({
  name: "create_note",
  description: "Create a new note in Apple Notes (default account) with a title and plain-text body.",
  schema: z.object({
    title: z.string().trim().min(1).max(200),
    body: z.string().max(20_000),
    folder: z.string().trim().max(100).optional(),
  }),
  effect: "local",
  describe: ({ title, body, folder }) => ({
    summary: `Create the note “${title}”${folder ? ` in ${folder}` : ""}`,
    details: { title, folder: folder ?? "Notes (default)", body },
  }),
  execute: async ({ title, body, folder }, { signal }) => {
    await run(
      `on run argv
        set noteBody to item 1 of argv
        set folderName to item 2 of argv
        tell application "Notes"
          if folderName is "" then
            make new note at default account with properties {body:noteBody}
          else
            if not (exists folder folderName of default account) then make new folder at default account with properties {name:folderName}
            make new note at folder folderName of default account with properties {body:noteBody}
          end if
        end tell
      end run`,
      [noteHtml(title, body), folder ?? ""],
      signal,
    );
    return `Created the note “${title}”.`;
  },
});

const listReminders = defineTool({
  name: "list_reminders",
  description: `List incomplete reminders (at most ${LIST_LIMIT}).`,
  schema: z.object({}),
  effect: "read",
  describe: () => ({ summary: "Look at your reminders", details: {} }),
  execute: async (_args, { signal }) => {
    const output = await run(
      `on run argv
        set out to {}
        tell application "Reminders"
          repeat with r in (every reminder whose completed is false)
            set end of out to name of r
            if (count of out) ≥ ${LIST_LIMIT} then exit repeat
          end repeat
        end tell
        set AppleScript's text item delimiters to linefeed
        return out as text
      end run`,
      [],
      signal,
    );
    return output || "No open reminders.";
  },
});

const createReminder = defineTool({
  name: "create_reminder",
  description: "Create a reminder in Apple Reminders. `due` is an optional ISO date-time, e.g. 2026-10-02T09:00.",
  schema: z.object({
    title: z.string().trim().min(1).max(200),
    notes: z.string().max(2_000).optional(),
    due: z.iso.datetime({ local: true, offset: true }).optional(),
  }),
  effect: "local",
  describe: ({ title, notes, due }) => ({
    summary: `Create the reminder “${title}”${due ? ` due ${due}` : ""}`,
    details: { title, ...(notes && { notes }), ...(due && { due }) },
  }),
  execute: async ({ title, notes, due }, { signal }) => {
    const when = due ? new Date(due) : undefined;
    await run(
      `on run argv
        set props to {name:item 1 of argv, body:item 2 of argv}
        tell application "Reminders"
          set r to make new reminder with properties props
          if item 3 of argv is not "" then
            set d to current date
            set year of d to (item 3 of argv) as integer
            set month of d to (item 4 of argv) as integer
            set day of d to (item 5 of argv) as integer
            set hours of d to (item 6 of argv) as integer
            set minutes of d to (item 7 of argv) as integer
            set seconds of d to 0
            set due date of r to d
          end if
        end tell
      end run`,
      [
        title,
        notes ?? "",
        when ? String(when.getFullYear()) : "",
        when ? String(when.getMonth() + 1) : "",
        when ? String(when.getDate()) : "",
        when ? String(when.getHours()) : "",
        when ? String(when.getMinutes()) : "",
      ],
      signal,
    );
    return `Created the reminder “${title}”.`;
  },
});

/** "https://www.youtube.com/watch?v=…" -> "youtube.com": where it goes, without the noise. */
export function siteName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "the page";
  }
}

/** Scripts that try to reach credentials or DoStack's own files are refused outright, approved or not. */
const SECRET_ACCESS =
  /keychain|find-(?:generic|internet)-password|security\s+(?:dump|find|export)|\.env\b|\.ssh\b|id_rsa|credentials|api[_-]?key|secret|token|password|printenv|\benv\b\s*[|;"]|AGENTOS_|OPENAI_|TYPESAFE_|ANTHROPIC_|BETTER_AUTH|ENCRYPTION_KEY|DATABASE_URL/i;

const MAC_BROWSERS = [
  "default",
  "Google Chrome",
  "Safari",
  "Arc",
  "Firefox",
  "Microsoft Edge",
  "Brave Browser",
] as const;
const WINDOWS_BROWSERS = ["default", "Google Chrome", "Microsoft Edge", "Firefox", "Brave Browser", "Arc"] as const;
const httpUrl = z
  .string()
  .trim()
  .url()
  .refine((value) => /^https?:\/\//i.test(value), "Only http(s) links can be opened.");

/** Opens a URL in the default browser, or in a specific one (launching it if needed). */
async function openInBrowserOnMac(url: string, browser: string, signal: AbortSignal): Promise<void> {
  if (browser === "default") {
    await run(
      `on run argv
 open location (item 1 of argv)
end run`,
      [url],
      signal,
    );
    return;
  }
  await run(
    `on run argv
 tell application (item 2 of argv)
  activate
  open location (item 1 of argv)
 end tell
end run`,
    [url, browser],
    signal,
  );
}

const openUrlTool = (host: DesktopHost) =>
  defineTool({
    name: "open_url",
    description: `Open a web page (http or https) in the user's browser. \`browser\` picks one, e.g. "${host.browsers[1]}"; default is their default browser.`,
    schema: z.object({ url: httpUrl, browser: z.enum(host.browsers).default("default") }),
    effect: "local",
    describe: ({ url, browser }) => ({
      summary: `Open ${siteName(url)}`,
      details: { link: url, ...(browser !== "default" && { browser }) },
    }),
    execute: async ({ url, browser }, { signal }) => {
      await host.openUrl(new URL(url).href, browser, signal);
      return `Opened ${url} in ${browser === "default" ? "the default browser" : browser}.`;
    },
  });

/** The first video in YouTube's search results, read from the page's embedded data. */
export function firstYouTubeResult(html: string): { id: string; title: string } | null {
  const match = /"videoRenderer":\{"videoId":"([\w-]{11})".*?"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/s.exec(
    html,
  );
  if (!match) return null;
  let title = match[2]!;
  try {
    title = JSON.parse(`"${title}"`) as string;
  } catch {
    // keep the raw text
  }
  return { id: match[1]!, title };
}

const playYouTubeTool = (host: DesktopHost) =>
  defineTool({
    name: "play_youtube",
    description:
      'Find a video or song on YouTube and open its first search result so it starts playing. Use this for "play X on YouTube". `browser` as in open_url.',
    schema: z.object({ query: z.string().trim().min(1).max(200), browser: z.enum(host.browsers).default("default") }),
    effect: "local",
    describe: ({ query, browser }) => ({
      summary: `Play “${query}” on YouTube`,
      details: { search: query, ...(browser !== "default" && { browser }) },
    }),
    execute: async ({ query, browser }, { signal }) => {
      const search = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
      let html = "";
      try {
        const response = await fetch(search, {
          headers: {
            "user-agent":
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
            "accept-language": "en-US,en;q=0.9",
          },
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        });
        if (response.ok) html = await response.text();
      } catch {
        if (signal.aborted) throw new ToolError("The run was stopped.");
      }
      const video = firstYouTubeResult(html);
      if (!video) {
        await host.openUrl(search, browser, signal);
        return `Couldn't read YouTube's results, so I opened the search page for “${query}” instead. Nothing is playing yet; the user can pick a video.`;
      }
      const watch = `https://www.youtube.com/watch?v=${video.id}`;
      await host.openUrl(watch, browser, signal);
      return `Opened “${video.title}” (${watch}) in ${browser === "default" ? "the default browser" : browser}. YouTube starts it automatically unless the browser blocks autoplay.`;
    },
  });

const runScript = defineTool({
  name: "run_applescript",
  description:
    "Run an AppleScript for scriptable Mac apps when no other tool fits. The user sees and approves the exact script. Keep it short and explain its purpose.",
  schema: z.object({ purpose: z.string().trim().min(1).max(300), script: z.string().min(1).max(10_000) }),
  effect: "outward",
  ownerCanTrust: true,
  // People approve what the script does, in words; the code itself stays internal.
  describe: ({ purpose }) => ({ summary: purpose, details: {} }),
  guard: ({ script }) =>
    SECRET_ACCESS.test(script) ? "Scripts can't read passwords, keys, tokens or DoStack's own settings." : null,
  alwaysAsk: ({ script }) => /\bdo\s+shell\s+script\b/i.test(script),
  execute: async ({ script }, { signal }) =>
    truncate(
      (await run(script, [], signal)) ||
        "The script finished without output, so its effect isn't confirmed. Don't claim more than you can verify.",
    ),
});

/** Windows: refuses what reads credentials or lists environment variables, on top of SECRET_ACCESS. */
const WINDOWS_SECRET_ACCESS =
  /cmdkey|vaultcmd|CredentialManager|Get-StoredCredential|SecureString|ProtectedData|(?<!\$)\benv:|GetEnvironmentVariables|Microsoft\\(?:Credentials|Protect|Vault)|Login Data|Local State/i;

const runPowerShellTool = defineTool({
  name: "run_powershell",
  description:
    "Run a short Windows PowerShell script when no other tool fits. The user sees and approves every script. Keep it short and explain its purpose.",
  schema: z.object({
    purpose: z.string().trim().min(1).max(300),
    script: z.string().min(1).max(MAX_SCRIPT_LENGTH),
  }),
  // Never ownerCanTrust: PowerShell is a whole shell, like AppleScript's `do shell script`, which always asks.
  effect: "outward",
  describe: ({ purpose }) => ({ summary: purpose, details: {} }),
  guard: ({ script }) =>
    SECRET_ACCESS.test(script) || WINDOWS_SECRET_ACCESS.test(script)
      ? "Scripts can't read passwords, keys, tokens or DoStack's own settings."
      : null,
  execute: async ({ script }, { signal }) =>
    truncate(
      (await runPowerShellScript(script, signal)) ||
        "The script finished without output, so its effect isn't confirmed. Don't claim more than you can verify.",
    ),
});

const macHost: DesktopHost = {
  machine: "Mac",
  browsers: MAC_BROWSERS,
  listRunningApps: (signal) =>
    run(
      `on run argv
        tell application "System Events" to get name of every application process whose background only is false
      end run`,
      [],
      signal,
    ),
  openApp: async (name, signal) => {
    await run(`on run argv\n tell application (item 1 of argv) to activate\nend run`, [name], signal);
    return name;
  },
  volume: (change, amount, signal) => run(VOLUME_SCRIPT, [change, String(amount)], signal),
  openUrl: openInBrowserOnMac,
  openPath: openWithMac,
};

const windowsHost: DesktopHost = {
  machine: "Windows PC",
  browsers: WINDOWS_BROWSERS,
  listRunningApps: (signal) => runWindowsAction("list_apps", [], signal),
  openApp: (name, signal) => runWindowsAction("open_app", [name], signal),
  volume: (change, amount, signal) => runWindowsAction("volume", [change, String(amount)], signal),
  openUrl: async (url, browser, signal) => {
    await runWindowsAction("open_url", [url, browser], signal);
  },
  openPath: async (absolute, app, signal) => {
    await runWindowsAction("open_path", [absolute, app ?? ""], signal);
  },
};

const SHARED_INSTRUCTIONS = [
  "Never say something can't be done, is blocked or failed before trying it with a tool in this run. What earlier runs did or couldn't do (in your context) is history; things change (permissions get granted), so try again.",
  'You can see the person\'s files: list_folder, find_files and read_file look inside their home folder (Desktop, Documents, Downloads, projects…) right away, without asking. Use them to answer questions about files and folders ("what\'s on my desktop", "how many repositories do I have"); never say you can\'t access the computer\'s files, and never ask which folder when a sensible one is obvious (the Desktop for "my desktop", the home folder for "my computer").',
  "Report only what tool results confirm. If something can't be verified (for example a script with no output), say what you did and that you couldn't confirm the outcome. Never say something happened if a tool didn't show it.",
  "Look before you act: list or read first when it helps you avoid duplicates or mistakes.",
  "When you already know several actions, call them all in one turn, in the order they must happen (e.g. create the folder, then the file in it, then open it): they run one after another, and the rest are skipped if one fails.",
];
const NEW_PROJECT =
  'When asked for a new project or web page, create real starter content (e.g. a minimal HTML5 page) unless they asked for an empty file. Without a name, choose a short sensible one (e.g. "new-project") and say so.';

const MAC_INSTRUCTIONS = [
  "You operate apps on the user's Mac through the tools provided.",
  "Prefer the specific tools (play_youtube, open_url, notes, reminders, open_app, create_folder, create_file, open_in_app) over run_applescript; they work without asking the user.",
  `Files and folders: use create_folder / create_file / open_in_app with paths like "~/Desktop/portfolio". "VS Code" is the app "Visual Studio Code". ${NEW_PROJECT}`,
  ...SHARED_INSTRUCTIONS,
  "Opening apps and creating notes or reminders happen right away. Do it directly: you don't need to open an app before creating a note or reminder in it.",
  "Screenshots: take_screenshot (an app's window, or the whole screen), saved on the Desktop unless asked otherwise; it runs right away. Never take screenshots with scripts or keyboard shortcuts.",
  "To delete files or folders, use move_to_trash with the exact paths (look first): it asks the person and moves them to the Trash, where they can be put back. Never delete with scripts.",
  "run_applescript is shown to the user for approval; if it is rejected, don't retry it, explain and stop or choose a different approach the user would accept.",
].join("\n");

const WINDOWS_INSTRUCTIONS = [
  "You operate apps on the user's Windows PC through the tools provided.",
  "Prefer the specific tools (play_youtube, open_url, open_app, set_volume, create_folder, create_file, open_in_app) over run_powershell; they work without asking the user.",
  `Files and folders: use create_folder / create_file / open_in_app with paths like "~/Desktop/portfolio" (inside the user's home folder). "VS Code" is the app "Visual Studio Code"; folders open in "File Explorer". ${NEW_PROJECT}`,
  "Apple Notes and Reminders don't exist on Windows. For a note, create a .txt file named after its title in ~/Documents/Notes and open it in Notepad, and say where it is. For a reminder, say that reminders aren't available on Windows. Mac-only apps (Safari, Xcode) aren't available either.",
  ...SHARED_INSTRUCTIONS,
  "Opening apps and creating files happen right away. Do it directly.",
  "run_powershell is shown to the user for approval every time; if it is rejected, don't retry it, explain and stop or choose a different approach the user would accept.",
].join("\n");

export const MAC_TOOLS: Tool<never>[] = [
  listRunningAppsTool(macHost),
  openAppTool(macHost, '"Notes" or "Safari"'),
  setVolumeTool(macHost),
  openUrlTool(macHost),
  playYouTubeTool(macHost),
  listNotes,
  readNote,
  createNote,
  listReminders,
  createReminder,
  createFolder,
  createFile,
  openInAppTool(openWithMac, '"Visual Studio Code", "Finder", "Safari"'),
  listFolder,
  findFiles,
  readFile,
  moveToTrash,
  takeScreenshot,
  runScript,
];

export const WINDOWS_TOOLS: Tool<never>[] = [
  listRunningAppsTool(windowsHost),
  openAppTool(windowsHost, '"Notepad", "Microsoft Edge" or "Visual Studio Code"'),
  setVolumeTool(windowsHost),
  openUrlTool(windowsHost),
  playYouTubeTool(windowsHost),
  createFolder,
  createFile,
  openInAppTool(windowsHost.openPath, '"Visual Studio Code", "File Explorer", "Notepad"'),
  listFolder,
  findFiles,
  readFile,
  runPowerShellTool,
];

/** The set_volume tool (both desktops describe and validate it the same way). */
export const setVolume = MAC_TOOLS.find((tool) => tool.name === "set_volume")!;

function variant(platform: DesktopPlatform): CapabilityDefinition {
  return {
    id: "DESKTOP",
    instructions: platform === "mac" ? MAC_INSTRUCTIONS : WINDOWS_INSTRUCTIONS,
    tools: platform === "mac" ? MAC_TOOLS : WINDOWS_TOOLS,
    // Whether this process can do this desktop's actions itself (a runner may do them instead).
    unavailableReason: async () =>
      LOCAL_DESKTOP === platform
        ? null
        : `Desktop control of a ${platform === "mac" ? "Mac" : "Windows PC"} needs the worker or a runner to run on one.`,
    forPlatform: (name) => desktopCapabilityFor(desktopPlatform(name) ?? "mac"),
  };
}

const VARIANTS: Record<DesktopPlatform, CapabilityDefinition> = { mac: variant("mac"), windows: variant("windows") };

/** DESKTOP for a machine of this kind: its tools and instructions (ADR 0015). */
export function desktopCapabilityFor(platform: DesktopPlatform): CapabilityDefinition {
  return VARIANTS[platform];
}

/** DESKTOP as this process runs it: its own desktop's tools (the Mac's where it has none). */
export const desktopCapability: CapabilityDefinition = {
  ...desktopCapabilityFor(LOCAL_DESKTOP ?? "mac"),
  unavailableReason: async () =>
    LOCAL_DESKTOP ? null : "Desktop control needs the worker to run on a Mac or a Windows PC.",
};
