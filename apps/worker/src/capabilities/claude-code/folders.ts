import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { ToolError } from "../types";

/** Parses CLAUDE_CODE_ROOTS (comma-separated absolute paths); defaults to the user's home folder. */
export function parseRoots(value: string | undefined): string[] {
  const roots = (value ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map(expandHome);
  return roots.length ? roots.map((root) => resolve(root)) : [homedir()];
}

function expandHome(path: string): string {
  return path === "~" ? homedir() : /^~[/\\]/.test(path) ? join(homedir(), path.slice(2)) : path;
}

/**
 * Resolves a folder the model named and checks it is an existing directory
 * inside an allowed root, after following symlinks, so Claude Code can only be
 * pointed at folders the operator allowed.
 */
export async function resolveFolder(input: string, roots: string[]): Promise<string> {
  const expanded = expandHome(input.trim());
  if (!isAbsolute(expanded)) throw new ToolError("Give the full path of the folder, e.g. /Users/you/code/project.");
  let real: string;
  try {
    real = await realpath(expanded);
    if (!(await stat(real)).isDirectory()) throw new Error("not a directory");
  } catch {
    throw new ToolError(`The folder ${input} doesn't exist or isn't a directory.`);
  }
  for (const root of roots) {
    const realRoot = await realpath(root).catch(() => root);
    const rel = relative(realRoot, real);
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) return real;
  }
  throw new ToolError(`DoStack isn't allowed to work in ${input}. Allowed folders: ${roots.join(", ")}.`);
}
