import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VOICE_HOTKEY } from "@agentos/contracts";
import { describe, expect, it, vi } from "vitest";
import { carbonHotkey, HeldHotkey } from "./hotkey";

const HELPER = join(__dirname, "..", "..", "build", "native", "dostack-hotkey");
const onMac = process.platform === "darwin";

describe("carbonHotkey", () => {
  it("maps the voice shortcut to Carbon's key code and modifiers", () => {
    // D is key code 2; control 0x1000 + option 0x0800 + command 0x0100.
    expect(carbonHotkey(VOICE_HOTKEY.mac.keys)).toEqual({ keyCode: 2, modifiers: 0x1900 });
    expect(carbonHotkey("cmd+shift+space")).toEqual({ keyCode: 49, modifiers: 0x0300 });
    expect(carbonHotkey("alt+f5")).toEqual({ keyCode: 96, modifiers: 0x0800 });
  });

  it("refuses keys it can't map", () => {
    expect(() => carbonHotkey("ctrl+hyper+d")).toThrow(/hyper/);
    expect(() => carbonHotkey("ctrl+é")).toThrow(/é/);
  });
});

describe("HeldHotkey", () => {
  const handlers = () => ({ down: vi.fn(), up: vi.fn(), lost: vi.fn() });

  it("reports presses and releases from the helper", async () => {
    // A stand-in helper: registers, then the shortcut goes down and up once, then it waits for its stdin.
    const dir = mkdtempSync(join(tmpdir(), "dostack-hotkey-"));
    const fake = join(dir, "fake-hotkey");
    writeFileSync(fake, "#!/bin/sh\necho ready\necho down\necho up\ncat >/dev/null\n");
    chmodSync(fake, 0o755);
    const events = handlers();
    const hotkey = new HeldHotkey(fake, VOICE_HOTKEY.mac.keys, events);
    if (!onMac) return expect(await hotkey.start()).toBe("unavailable");
    expect(await hotkey.start()).toBe("ready");
    await vi.waitFor(() => expect(events.up).toHaveBeenCalledTimes(1));
    expect(events.down).toHaveBeenCalledTimes(1);
    hotkey.stop();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(events.lost).not.toHaveBeenCalled(); // stopping on purpose isn't losing it
  });

  it("is unavailable without the helper", async () => {
    expect(await new HeldHotkey("/nonexistent/dostack-hotkey", VOICE_HOTKEY.mac.keys, handlers()).start()).toBe(
      "unavailable",
    );
  });

  // The real helper (built by scripts/build-native.mjs): registers with Carbon, and a second copy is told
  // the shortcut is taken instead of both reacting to one press.
  it.skipIf(!onMac || !existsSync(HELPER))("registers the shortcut exclusively", async () => {
    const keys = "ctrl+alt+cmd+shift+f12"; // unlikely to be in use on the machine running the tests
    const first = new HeldHotkey(HELPER, keys, handlers());
    const second = new HeldHotkey(HELPER, keys, handlers());
    try {
      expect(await first.start()).toBe("ready");
      expect(await second.start()).toBe("taken");
    } finally {
      first.stop();
      second.stop();
    }
  });
});
