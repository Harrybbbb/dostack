import { spawn } from "node:child_process";

export class AppleScriptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppleScriptError";
  }
}

/**
 * Runs an AppleScript with `osascript`. User-supplied values travel as
 * `argv` items (read inside `on run argv`), never spliced into the script, so
 * they can't change what the script does.
 */
export function runAppleScript(
  script: string,
  args: string[] = [],
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("osascript", ["-", ...args], { stdio: ["pipe", "pipe", "pipe"], signal: options.signal });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new AppleScriptError("The desktop action timed out."));
    }, options.timeoutMs ?? 30_000);
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new AppleScriptError(error.name === "AbortError" ? "The run was stopped." : "Could not start osascript."));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new AppleScriptError(explain(stderr)));
    });
    child.stdin.end(script);
  });
}

/** Short, actionable messages for common macOS failures. */
function explain(stderr: string): string {
  if (/-1743|not allowed|Not authorized/i.test(stderr)) {
    return "macOS blocked the action. Allow the worker's terminal app under System Settings → Privacy & Security → Automation.";
  }
  if (/-1728|Can.t get/i.test(stderr)) return "The item wasn't found.";
  if (/-600|isn.t running/i.test(stderr)) return "The app isn't running.";
  const line = stderr.split("\n").find((l) => l.trim()) ?? "Unknown error";
  return `AppleScript failed: ${line.replace(/^\d+:\d+: execution error: /, "").slice(0, 300)}`;
}
