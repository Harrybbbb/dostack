import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Loads the nearest `.env` walking up from `startDir` (the repo root `.env` in
 * development). Variables already set in the process environment win, so
 * deployments configure via real env vars and never need the file.
 */
export function loadDotEnv(startDir = process.cwd()): string | undefined {
  let dir = startDir;
  for (;;) {
    const candidate = join(dir, ".env");
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}
