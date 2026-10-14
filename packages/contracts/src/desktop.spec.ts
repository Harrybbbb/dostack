import { describe, expect, it } from "vitest";
import { appPathSchema, hotkeyAccelerator, notchGeometrySchema } from "./desktop";
import { canTransitionRun, sendRunMessageRequestSchema } from "./runs";
import { VOICE_HOTKEY } from "./voice";

describe("hotkeyAccelerator", () => {
  it("turns the voice shortcuts into Electron accelerators", () => {
    expect(hotkeyAccelerator(VOICE_HOTKEY.mac.keys)).toBe("Control+Alt+Command+D");
    expect(hotkeyAccelerator(VOICE_HOTKEY.windows.keys)).toBe("Control+Alt+Space");
    expect(hotkeyAccelerator("cmd+shift+F12")).toBe("Command+Shift+F12");
  });

  it("refuses keys it can't register", () => {
    expect(() => hotkeyAccelerator("ctrl+hyper+d")).toThrow(/hyper/);
    expect(() => hotkeyAccelerator("ctrl+f25")).toThrow();
  });
});

describe("appPathSchema", () => {
  it("accepts paths on the app's own origin only", () => {
    expect(appPathSchema.safeParse("/runs/abc?x=1").success).toBe(true);
    for (const path of ["https://evil.example", "//evil.example/x", "runs", "/\\evil.example", ""]) {
      expect(appPathSchema.safeParse(path).success).toBe(false);
    }
  });
});

describe("notchGeometrySchema", () => {
  it("accepts a notch or none, and refuses nonsense sizes", () => {
    expect(notchGeometrySchema.safeParse({ notch: { width: 179, height: 32 }, menuBarHeight: 32 }).success).toBe(true);
    expect(notchGeometrySchema.safeParse({ notch: null, menuBarHeight: 24 }).success).toBe(true);
    expect(notchGeometrySchema.safeParse({ notch: { width: -1, height: 32 }, menuBarHeight: 32 }).success).toBe(false);
  });
});

describe("continuing a finished run (ADR 0017)", () => {
  it("lets a succeeded or failed run be queued again, never a cancelled or timed-out one", () => {
    expect(canTransitionRun("SUCCEEDED", "QUEUED")).toBe(true);
    expect(canTransitionRun("FAILED", "QUEUED")).toBe(true);
    expect(canTransitionRun("SUCCEEDED", "RUNNING")).toBe(false);
    expect(canTransitionRun("CANCELLED", "QUEUED")).toBe(false);
    expect(canTransitionRun("TIMED_OUT", "QUEUED")).toBe(false);
  });

  it("continues only when asked", () => {
    expect(sendRunMessageRequestSchema.parse({ text: "and Japan?" }).continue).toBeUndefined();
    expect(sendRunMessageRequestSchema.parse({ text: "and Japan?", continue: true }).continue).toBe(true);
  });
});
