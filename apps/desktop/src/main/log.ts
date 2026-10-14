import { appendFile, mkdirSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";

type Level = "info" | "warn" | "error";

let file: string | null = null;

/**
 * A small log for support (~/Library/Logs/DoStack/main.log). Plain messages only: never addresses with
 * query strings, cookies, tokens or page content.
 */
export function log(level: Level, message: string): void {
  const line = `${new Date().toISOString()} ${level.toUpperCase()} ${message}\n`;
  if (!app.isPackaged) process.stderr.write(line);
  try {
    if (!file) {
      const dir = app.getPath("logs");
      mkdirSync(dir, { recursive: true });
      file = join(dir, "main.log");
    }
    appendFile(file, line, () => undefined);
  } catch {
    // Logging must never take the app down.
  }
}
