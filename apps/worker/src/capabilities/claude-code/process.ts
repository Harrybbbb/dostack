import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { ToolError } from "../types";

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Environment variables that belong to DoStack and must never reach child processes. */
const PRIVATE_ENV = [
  "OPENAI_API_KEY",
  "TYPESAFE_API_KEY",
  "DATABASE_URL",
  "REDIS_URL",
  "BETTER_AUTH_SECRET",
  "ENCRYPTION_KEY",
  "DEV_TEST_PASSWORD",
  "DEV_TEST_EMAIL",
  "TEST_DATABASE_URL",
  "WORKER_TEST_DATABASE_URL",
];

export function childEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of PRIVATE_ENV) delete env[key];
  for (const [key, value] of Object.entries(extra)) if (value !== undefined) env[key] = value;
  return env;
}

const WINDOWS = process.platform === "win32";

/**
 * Stops a process and everything it started: its process group on macOS/Linux, its process tree on Windows
 * (which has no process groups to signal).
 */
function stopTree(pid: number, signal: NodeJS.Signals): void {
  try {
    if (WINDOWS) spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
    else process.kill(-pid, signal);
  } catch {
    // already exited
  }
}

/**
 * Runs a program with an argument array (no shell), in its own process group
 * so cancellation stops everything it started. Output is capped.
 *
 * On Windows only real programs start this way (Node refuses .cmd/.bat without a shell, which would parse the
 * arguments), so Claude Code needs its native install there (claude.exe), not the npm one.
 */
export function runCommand(
  command: string,
  args: string[],
  options: {
    cwd: string;
    timeoutMs: number;
    signal: AbortSignal;
    env?: NodeJS.ProcessEnv;
    onLine?: (line: string) => void;
    maxOutput?: number;
  },
): Promise<CommandResult> {
  const max = options.maxOutput ?? 200_000;
  return new Promise((resolve, reject) => {
    if (options.signal.aborted) return reject(new ToolError("The run was stopped."));
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? childEnv(),
      // A new process group to stop as a whole; on Windows `detached` would open a console window instead.
      detached: !WINDOWS,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const killGroup = (signal: NodeJS.Signals) => {
      if (child.pid) stopTree(child.pid, signal);
    };
    const stop = (reason: string) => {
      if (settled) return;
      killGroup("SIGTERM");
      setTimeout(() => killGroup("SIGKILL"), 5_000).unref();
      settled = true;
      reject(new ToolError(reason));
    };
    const timer = setTimeout(() => stop("The command timed out."), options.timeoutMs);
    const onAbort = () => stop("The run was stopped.");
    options.signal.addEventListener("abort", onAbort, { once: true });

    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (stdout.length < max) stdout += `${line}\n`;
      options.onLine?.(line);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < max) stderr += chunk.toString("utf8");
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
      if (settled) return;
      settled = true;
      reject(
        new ToolError(
          error.code === "ENOENT"
            ? `${command} isn't installed on the worker machine${WINDOWS ? " (on Windows, use its native installer)" : ""}.`
            : `Could not start ${command}.`,
        ),
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
      if (settled) return;
      settled = true;
      resolve({ code, stdout, stderr });
    });
  });
}
