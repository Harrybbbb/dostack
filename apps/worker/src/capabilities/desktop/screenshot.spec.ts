import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Tool, type ToolContext } from "../types";
import { responsibleApp, takeScreenshot } from "./screenshot";

const fake = vi.hoisted(() => ({ home: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => fake.home };
});

const tool = takeScreenshot as unknown as Tool<{ app?: string; path?: string }>;
const context = { signal: new AbortController().signal } as ToolContext;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

/**
 * Real captures (opt-in, AGENTOS_DESKTOP_TESTS=1: they bring Finder forward) need a Mac whose terminal (or
 * app) may record the screen.
 */
function canCapture(): boolean {
  if (process.platform !== "darwin" || process.env.AGENTOS_DESKTOP_TESTS !== "1") return false;
  try {
    const script = `ObjC.import("CoreGraphics"); ObjC.bindFunction("CGPreflightScreenCaptureAccess", ["bool", []]); $.CGPreflightScreenCaptureAccess()`;
    return execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", script]).toString().trim() === "true";
  } catch {
    return false;
  }
}

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "dostack-home-"));
  fake.home = home;
  await mkdir(join(home, "Desktop"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("take_screenshot", () => {
  it("runs without asking, and says what and where", () => {
    expect(takeScreenshot.effect).toBe("local");
    expect(tool.describe({ app: "Notes" })).toEqual({
      summary: "Take a screenshot of Notes and save it to the Desktop",
      details: { app: "Notes", folder: "the Desktop" },
    });
  });

  it("only saves inside the home folder, never in hidden folders", async () => {
    await expect(tool.execute({ path: "/tmp/shot.png" }, context)).rejects.toThrow(/home folder/);
    await expect(tool.execute({ path: "~/.ssh" }, context)).rejects.toThrow(/hidden/);
    await expect(tool.execute({ path: "~/Missing/shot.png" }, context)).rejects.toThrow(/doesn't exist/);
  });

  it.skipIf(!canCapture())("saves the screen on the Desktop with macOS's naming, never overwriting", async () => {
    const first = await tool.execute({}, context);
    expect(first).toMatch(
      /^Saved a screenshot of the screen to ~\/Desktop\/Screenshot \d{4}-\d\d-\d\d at \d\d\.\d\d\.\d\d\.png\.$/,
    );
    const again = await tool.execute({ path: "~/Desktop/shot.png" }, context);
    const twice = await tool.execute({ path: "~/Desktop/shot.png" }, context);
    expect(again).toContain("~/Desktop/shot.png");
    expect(twice).toContain("~/Desktop/shot 2.png");
    const files = await readdir(join(home, "Desktop"));
    expect(files).toHaveLength(3);
    for (const file of files) expect((await readFile(join(home, "Desktop", file))).subarray(0, 4)).toEqual(PNG);
  });

  it.skipIf(!canCapture())("captures one app's window, opening it first if it isn't on screen", async () => {
    const out = await tool.execute({ app: "Finder", path: "~/Desktop" }, context);
    expect(out).toMatch(/^Saved a screenshot of Finder to ~\/Desktop\/Screenshot Finder .+\.png\.$/);
  });

  it("names the app macOS asks permissions of", async () => {
    const app = await responsibleApp();
    if (process.platform === "darwin") expect(app === null || /^[\w .-]+$/.test(app)).toBe(true);
  });
});
