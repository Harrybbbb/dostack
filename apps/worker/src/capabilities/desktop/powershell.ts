import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { childEnv } from "../claude-code/process";
import { ToolError } from "../types";

const PRELUDE = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false",
].join("\n");

/** Scripts travel base64-encoded on the command line, which Windows caps at 32,767 characters. */
export const MAX_SCRIPT_LENGTH = 8_000;

/**
 * Full-line comments and blank lines removed, so the shared file fits on a command line. The Python runner
 * does the same (runner/windows.py).
 */
export function compactScript(source: string): string {
  return source
    .split(/\r?\n/)
    .filter((line) => line.trim() && !line.trimStart().startsWith("#"))
    .join("\n");
}

let library: string | undefined;
/** windows.ps1: the Windows desktop actions, shared byte for byte with the Python runner. */
export function windowsLibrary(source?: string): string {
  if (source !== undefined) return compactScript(source);
  return (library ??= compactScript(readFileSync(join(__dirname, "windows.ps1"), "utf8")));
}

/**
 * Runs Windows PowerShell with the script base64-encoded on the command line (no shell, no temp file).
 * `values` become environment variables the script reads; they're never spliced into the script, so they
 * can't change what it does. DoStack's own secrets never reach the process (`childEnv`).
 */
export function runPowerShell(
  script: string,
  values: Record<string, string> = {},
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const child = spawn(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { stdio: ["ignore", "pipe", "pipe"], env: childEnv(values), windowsHide: true, signal: options.signal },
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new ToolError("The desktop action timed out."));
    }, options.timeoutMs ?? 30_000);
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new ToolError(error.name === "AbortError" ? "The run was stopped." : "Could not start PowerShell."));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new ToolError(explainPowerShell(stderr)));
    });
  });
}

/** One action of windows.ps1 ("open_app", "volume", …) with its values as DOSTACK_ARG_1, DOSTACK_ARG_2, … */
export function runWindowsAction(action: string, args: string[], signal: AbortSignal): Promise<string> {
  const values: Record<string, string> = { DOSTACK_ACTION: action };
  args.forEach((value, index) => (values[`DOSTACK_ARG_${index + 1}`] = value));
  return runPowerShell(windowsLibrary(), values, { signal });
}

/** A script an agent wrote (approved by a person first), with failures reported the same way. */
export function runPowerShellScript(script: string, signal: AbortSignal): Promise<string> {
  return runPowerShell(
    `${PRELUDE}\ntry {\n${script}\n} catch {\n[Console]::Error.WriteLine('DOSTACK: The script failed: ' + $_.Exception.Message)\nexit 1\n}`,
    {},
    { signal, timeoutMs: 60_000 },
  );
}

/** The message meant for people ("DOSTACK: …"), or the first readable line of what PowerShell said. */
export function explainPowerShell(stderr: string): string {
  const marked = /DOSTACK: (.+)/.exec(stderr);
  if (marked) return marked[1]!.trim().slice(0, 300);
  const line = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("#< CLIXML") && !l.startsWith("<"));
  return `The Windows action failed: ${(line ?? "unknown error").slice(0, 300)}`;
}
