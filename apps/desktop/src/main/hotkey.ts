import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";

/** macOS virtual key codes (ANSI layout, by position, as Carbon hot keys use them). */
const KEY_CODES: Record<string, number> = {
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  "1": 18,
  "2": 19,
  "3": 20,
  "4": 21,
  "6": 22,
  "5": 23,
  "9": 25,
  "7": 26,
  "8": 28,
  "0": 29,
  o: 31,
  u: 32,
  i: 34,
  p: 35,
  l: 37,
  j: 38,
  k: 40,
  n: 45,
  m: 46,
  space: 49,
  f1: 122,
  f2: 120,
  f3: 99,
  f4: 118,
  f5: 96,
  f6: 97,
  f7: 98,
  f8: 100,
  f9: 101,
  f10: 109,
  f11: 103,
  f12: 111,
};
/** Carbon modifier masks (cmdKey, shiftKey, optionKey, controlKey). */
const MODIFIERS: Record<string, number> = { cmd: 0x0100, shift: 0x0200, alt: 0x0800, ctrl: 0x1000 };

/** A shortcut in `VOICE_HOTKEY` form ("ctrl+alt+cmd+d") as Carbon's key code and modifier mask. */
export function carbonHotkey(keys: string): { keyCode: number; modifiers: number } {
  const parts = keys
    .toLowerCase()
    .split("+")
    .map((part) => part.trim());
  const key = parts.pop() ?? "";
  const keyCode = KEY_CODES[key];
  if (keyCode === undefined) throw new Error(`Unsupported shortcut key: ${key}`);
  let modifiers = 0;
  for (const part of parts) {
    const mask = MODIFIERS[part];
    if (mask === undefined) throw new Error(`Unsupported modifier: ${part}`);
    modifiers |= mask;
  }
  return { keyCode, modifiers };
}

export type HotkeyStart = "ready" | "taken" | "unavailable";

/**
 * The voice shortcut with presses *and* releases, so it can be held to talk (ADR 0017). Electron's
 * globalShortcut reports presses only, so a tiny helper (native/hotkey.swift) registers it with Carbon, which
 * needs no Accessibility or Input Monitoring permission, and reports `down` / `up`. The helper exits when
 * the app does (its stdin closes).
 */
export class HeldHotkey {
  private child: ChildProcess | null = null;

  constructor(
    private readonly helper: string,
    private readonly keys: string,
    readonly handlers: { down(): void; up(): void; lost(): void },
  ) {}

  start(): Promise<HotkeyStart> {
    if (process.platform !== "darwin" || !existsSync(this.helper)) return Promise.resolve("unavailable");
    const { keyCode, modifiers } = carbonHotkey(this.keys);
    return new Promise((resolve) => {
      let settled = false;
      let ready = false;
      const settle = (result: HotkeyStart) => {
        if (settled) return;
        settled = true;
        ready = result === "ready";
        resolve(result);
      };
      const child = spawn(this.helper, [String(keyCode), String(modifiers)], { stdio: ["pipe", "pipe", "ignore"] });
      this.child = child;
      createInterface({ input: child.stdout! }).on("line", (line) => {
        if (line === "ready") settle("ready");
        else if (line === "taken") settle("taken");
        else if (line === "down") this.handlers.down();
        else if (line === "up") this.handlers.up();
      });
      child.on("error", () => settle("unavailable"));
      child.on("exit", () => {
        const unexpected = this.child === child && ready; // not stop(), and it had been working
        if (this.child === child) this.child = null;
        settle("unavailable");
        if (unexpected) this.handlers.lost();
      });
      setTimeout(() => settle("unavailable"), 3_000);
    });
  }

  stop(): void {
    const child = this.child;
    this.child = null;
    child?.stdin?.end();
    child?.kill();
  }
}
