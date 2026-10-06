import { readFileSync } from "node:fs";
import { join } from "node:path";

// Resolves to apps/worker/package.json from both src/ (tests) and dist/ (runtime).
export const APP_VERSION: string = (
  JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as { version: string }
).version;
