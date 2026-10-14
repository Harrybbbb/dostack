// Compiles the voice shortcut helper (native/hotkey.swift) for Apple silicon and Intel into one binary,
// build/native/dostack-hotkey, which electron-builder ships in the app's Resources. Needs the Xcode command
// line tools (swiftc, lipo); without them it says so and the app falls back to a tap-only shortcut.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "build/native");
const source = join(root, "native/hotkey.swift");

if (process.platform !== "darwin") process.exit(0);
mkdirSync(out, { recursive: true });
try {
  const parts = [];
  for (const arch of ["arm64", "x86_64"]) {
    const part = join(out, `dostack-hotkey-${arch}`);
    execFileSync("swiftc", ["-O", "-target", `${arch}-apple-macos12`, source, "-o", part], { stdio: "pipe" });
    parts.push(part);
  }
  execFileSync("lipo", ["-create", ...parts, "-output", join(out, "dostack-hotkey")]);
  for (const part of parts) rmSync(part);
  console.log("Built build/native/dostack-hotkey (arm64 + x86_64).");
} catch (error) {
  console.warn(`Couldn't build the voice shortcut helper (${error.message.split("\n")[0]}); hold-to-talk won't work.`);
}
