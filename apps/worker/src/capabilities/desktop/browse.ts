import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { z } from "zod";
import { defineTool, ToolError, truncate } from "../types";
import { assertRealInside, homePath, kind, pathSchema, safeDisplay } from "./files";
import { runAppleScript } from "./osascript";

/**
 * Looking at the person's files (ADR 0017 amendment: agents can see what's on the computer), and putting
 * things in the Trash. Same boundaries as files.ts: inside the home folder (which itself may be looked at),
 * never hidden folders, ~/Library or ~/AppData. Looking is `read`; moving to the Trash deletes, so it's
 * `outward` and the person approves the exact items first. Mirrored by the Python runner (tools.py).
 */

/** Never listed into: dependencies and build output say nothing about the person's files. */
const SKIPPED_FOLDERS = new Set(["node_modules", "library", "appdata"]);
/** Keys, certificates, password stores and the like: never read, whatever folder they're in. */
const SECRET_FILE =
  /^(?:id_[a-z0-9]+(?:\.pub)?|credentials(?:\.json)?|.*\.(?:pem|key|p12|pfx|keychain|keychain-db|kdbx|gpg|asc|ovpn)|.*(?:password|passwd|secret|token).*)$/i;
const MAX_LISTED = 200;
const MAX_READ_BYTES = 2_000_000;
const READ_CHARS = 7_000;
const MAX_VISITED = 20_000;
const MAX_DEPTH = 6;

const hidden = (name: string) => name.startsWith(".");

function size(bytes: number): string {
  if (bytes < 1_000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1_000)} KB`;
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

const day = (date: Date) => date.toISOString().slice(0, 10);

async function isRepository(folder: string): Promise<boolean> {
  return Boolean(await stat(join(folder, ".git")).catch(() => null));
}

/** A folder to look in: inside home (or home itself), real, and a folder. */
async function folderToBrowse(path: string) {
  const target = homePath(path, homedir(), { allowHome: true });
  await assertRealInside(target.absolute);
  const found = await kind(target.absolute);
  if (!found) throw new ToolError(`${target.display} doesn't exist.`);
  if (found !== "folder") throw new ToolError(`${target.display} is a file. Use read_file to read it.`);
  return target;
}

export const listFolder = defineTool({
  name: "list_folder",
  description:
    'List what\'s in a folder inside the home folder (default "~/Desktop"; "~" is the home folder): its folders (marking Git repositories) and files, with sizes and dates. Use it to answer questions about the person\'s files instead of saying you can\'t see them.',
  schema: z.object({ path: pathSchema.default("~/Desktop") }),
  effect: "read",
  describe: ({ path }) => {
    const shown = safeDisplay(path);
    return { summary: `Look in ${shown}`, details: { folder: shown } };
  },
  execute: async ({ path }, { signal }) => {
    const target = await folderToBrowse(path);
    const entries = (await readdir(target.absolute, { withFileTypes: true })).filter((e) => !hidden(e.name));
    const folders: string[] = [];
    const files: string[] = [];
    let repositories = 0;
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (signal.aborted) throw new ToolError("Stopped.");
      const absolute = join(target.absolute, entry.name);
      const info = await stat(absolute).catch(() => null);
      if (!info) continue;
      if (info.isDirectory()) {
        const repository = await isRepository(absolute);
        if (repository) repositories += 1;
        folders.push(`- ${entry.name}/${repository ? " (Git repository)" : ""} · modified ${day(info.mtime)}`);
      } else {
        files.push(`- ${entry.name} · ${size(info.size)} · modified ${day(info.mtime)}`);
      }
    }
    const heading =
      `${target.display}: ${folders.length} folder${folders.length === 1 ? "" : "s"}` +
      `${repositories ? ` (${repositories} ${repositories === 1 ? "is a Git repository" : "are Git repositories"})` : ""}` +
      `, ${files.length} file${files.length === 1 ? "" : "s"} (hidden items not shown).`;
    const lines = [...(folders.length ? ["Folders:", ...folders] : []), ...(files.length ? ["Files:", ...files] : [])];
    const shown = lines.slice(0, MAX_LISTED + 2);
    const more = lines.length > shown.length ? `\n… and ${lines.length - shown.length} more.` : "";
    return truncate(`${heading}\n${shown.join("\n")}${more}`);
  },
});

export const readFile = defineTool({
  name: "read_file",
  description:
    "Read a text file inside the home folder (notes, code, Markdown, CSV, JSON…), up to the first few thousand characters. Not for binaries (PDFs, images) or keys and passwords.",
  schema: z.object({ path: pathSchema }),
  effect: "read",
  guard: ({ path }) =>
    SECRET_FILE.test(basename(path.trim())) ? "DoStack doesn't read keys, certificates or password files." : null,
  describe: ({ path }) => {
    const shown = safeDisplay(path);
    return { summary: `Read ${shown}`, details: { file: shown } };
  },
  execute: async ({ path }) => {
    const target = homePath(path);
    await assertRealInside(target.absolute);
    const info = await stat(target.absolute).catch(() => null);
    if (!info) throw new ToolError(`${target.display} doesn't exist.`);
    if (info.isDirectory()) throw new ToolError(`${target.display} is a folder. Use list_folder to see what's in it.`);
    if (info.size > MAX_READ_BYTES) throw new ToolError(`${target.display} is too large to read (${size(info.size)}).`);
    const handle = await open(target.absolute, "r");
    try {
      const buffer = Buffer.alloc(Math.min(info.size, READ_CHARS * 4));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const bytes = buffer.subarray(0, bytesRead);
      if (bytes.subarray(0, 8_000).includes(0)) {
        throw new ToolError(`${target.display} isn't a text file (it may be a PDF, an image or an app file).`);
      }
      const text = bytes.toString("utf8");
      const cut = text.length > READ_CHARS || info.size > bytesRead;
      return `${target.display} (${size(info.size)}):\n${text.slice(0, READ_CHARS)}${cut ? "\n… [only the start of the file is shown]" : ""}`;
    } finally {
      await handle.close();
    }
  },
});

const findKinds = ["any", "file", "folder", "git_repository"] as const;

export const findFiles = defineTool({
  name: "find_files",
  description:
    'Search a folder inside the home folder and the folders in it (default "~", a few levels deep) for files or folders by part of the name or by extension, or for Git repositories (`kind: "git_repository"`, e.g. "how many repositories do I have"). Hidden folders and node_modules are skipped.',
  schema: z.object({
    folder: pathSchema.default("~"),
    name_contains: z.string().trim().max(100).optional(),
    extension: z.string().trim().max(20).optional().describe('e.g. "pdf" or ".pdf"'),
    kind: z.enum(findKinds).default("any"),
  }),
  effect: "read",
  describe: ({ folder, name_contains, extension, kind: wanted }) => {
    const shown = safeDisplay(folder);
    const what =
      wanted === "git_repository"
        ? "Git repositories"
        : [name_contains && `“${name_contains}”`, extension && `.${extension.replace(/^\./, "")} files`]
            .filter(Boolean)
            .join(" ") || (wanted === "folder" ? "folders" : "files");
    return { summary: `Find ${what} in ${shown}`, details: { folder: shown, looking_for: what } };
  },
  execute: async ({ folder, name_contains, extension, kind: wanted }, { signal }) => {
    const root = await folderToBrowse(folder);
    const needle = name_contains?.toLowerCase();
    const suffix = extension ? `.${extension.replace(/^\./, "").toLowerCase()}` : undefined;
    const found: string[] = [];
    let visited = 0;
    let complete = true;
    const queue: { absolute: string; display: string; depth: number }[] = [
      { absolute: root.absolute, display: root.display, depth: 0 },
    ];
    while (queue.length > 0) {
      if (signal.aborted) throw new ToolError("Stopped.");
      const current = queue.shift()!;
      const entries = await readdir(current.absolute, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (hidden(entry.name) || entry.isSymbolicLink()) continue;
        if (++visited > MAX_VISITED) {
          complete = false;
          break;
        }
        const absolute = join(current.absolute, entry.name);
        const display = current.display === "~" ? `~/${entry.name}` : `${current.display}/${entry.name}`;
        if (entry.isDirectory()) {
          if (SKIPPED_FOLDERS.has(entry.name.toLowerCase())) continue;
          const repository = await isRepository(absolute);
          if (wanted === "git_repository") {
            if (repository) found.push(display);
            // Repositories inside repositories (submodules) are part of the one found.
            else if (current.depth + 1 < MAX_DEPTH) queue.push({ absolute, display, depth: current.depth + 1 });
            continue;
          }
          if (wanted !== "file" && !suffix && (!needle || entry.name.toLowerCase().includes(needle))) {
            found.push(`${display}/${repository ? " (Git repository)" : ""}`);
          }
          if (current.depth + 1 < MAX_DEPTH) queue.push({ absolute, display, depth: current.depth + 1 });
        } else if (entry.isFile() && (wanted === "any" || wanted === "file")) {
          const name = entry.name.toLowerCase();
          if ((!needle || name.includes(needle)) && (!suffix || extname(name) === suffix)) found.push(display);
        }
      }
      if (!complete) break;
    }
    const noun = wanted === "git_repository" ? "Git repositor" : "match";
    const plural = wanted === "git_repository" ? (found.length === 1 ? "y" : "ies") : found.length === 1 ? "" : "es";
    const scope = `in ${root.display} (up to ${MAX_DEPTH} folders deep, hidden folders and node_modules skipped)`;
    const limit = complete
      ? ""
      : `\nStopped after looking at ${MAX_VISITED.toLocaleString("en")} items, so there may be more.`;
    if (found.length === 0)
      return `Found no ${wanted === "git_repository" ? "Git repositories" : "matches"} ${scope}.${limit}`;
    const shown = found.slice(0, MAX_LISTED);
    const more = found.length > shown.length ? `\n… and ${found.length - shown.length} more.` : "";
    return truncate(
      `Found ${found.length} ${noun}${plural} ${scope}:\n${shown.map((p) => `- ${p}`).join("\n")}${more}${limit}`,
    );
  },
});

/** Finder's "Move to Trash" (recoverable with "Put Back"), the items passed as argv, never in the script. */
const TRASH_SCRIPT = `on run argv
  set theItems to {}
  repeat with p in argv
    set end of theItems to (POSIX file (p as text)) as alias
  end repeat
  tell application "Finder" to delete theItems
  return (count of theItems) as text
end run`;

export const moveToTrash = defineTool({
  name: "move_to_trash",
  description:
    "Delete files or folders inside the home folder by moving them to the Trash (the person can put them back). Always shown to the person for approval first, with the exact items. Look first (list_folder / find_files) so the paths are exact.",
  schema: z.object({ paths: z.array(pathSchema).min(1).max(50) }),
  effect: "outward",
  describe: ({ paths }) => {
    const shown = paths.map(safeDisplay);
    const names = shown.length <= 3 ? shown.join(", ") : `${shown.slice(0, 3).join(", ")} and ${shown.length - 3} more`;
    return {
      summary: `Move ${shown.length === 1 ? shown[0] : `${shown.length} items`} to the Trash${shown.length === 1 ? "" : `: ${names}`}`,
      details: { items: shown.join("\n") },
    };
  },
  execute: async ({ paths }, { signal }) => {
    const targets = [];
    for (const path of paths) {
      const target = homePath(path);
      // A whole top-level folder (~/Desktop, ~/Documents) is never deleted, even with approval.
      if (!target.display.slice(2).includes("/")) {
        throw new ToolError(`DoStack won't delete ${target.display} itself; pick the items inside it.`);
      }
      await assertRealInside(target.absolute);
      if (!(await kind(target.absolute))) throw new ToolError(`${target.display} doesn't exist (nothing was deleted).`);
      targets.push(target);
    }
    try {
      await runAppleScript(
        TRASH_SCRIPT,
        targets.map((t) => t.absolute),
        { signal },
      );
    } catch {
      throw new ToolError(
        "Couldn't move them to the Trash. If macOS asked whether DoStack may control Finder, allow it and try again.",
      );
    }
    const missing = [];
    for (const target of targets) if (await kind(target.absolute)) missing.push(target.display);
    if (missing.length) throw new ToolError(`These are still there: ${missing.join(", ")}.`);
    return `Moved to the Trash: ${targets.map((t) => t.display).join(", ")}. They can be put back from the Trash.`;
  },
});
