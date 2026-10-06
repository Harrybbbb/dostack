import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Tool, type ToolContext } from "../types";

import { createFile, createFolder, homePath } from "./files";

const fake = vi.hoisted(() => ({ home: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => fake.home };
});
let home: string;

const context = { signal: new AbortController().signal } as ToolContext;
const run = (tool: unknown, args: Record<string, unknown>) =>
  (tool as Tool<Record<string, unknown>>).execute(args, context);

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "dostack-home-"));
  fake.home = home;
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("homePath", () => {
  it("accepts ~, relative and absolute paths inside home", () => {
    expect(homePath("~/Desktop/site", home)).toEqual({
      absolute: join(home, "Desktop/site"),
      display: "~/Desktop/site",
    });
    expect(homePath("Desktop/site", home).display).toBe("~/Desktop/site");
    expect(homePath(join(home, "Desktop"), home).display).toBe("~/Desktop");
  });

  it.each([
    "/etc/hosts",
    "~/../other",
    "~",
    "~/.ssh/config",
    "~/code/.env",
    "~/Library/Preferences/x",
    "~/library/x",
    "~/AppData/Roaming/x",
  ])("refuses %j", (path) => expect(() => homePath(path, home)).toThrow());
});

describe("file tools", () => {
  it("creates a folder and a file with content, and never overwrites", async () => {
    expect(await run(createFolder, { path: "~/Desktop/portfolio" })).toBe("Created the folder ~/Desktop/portfolio.");
    expect(await run(createFolder, { path: "~/Desktop/portfolio" })).toContain("already exists");
    const html = "<!doctype html><title>Hi</title>";
    expect(await run(createFile, { path: "~/Desktop/portfolio/index.html", content: html })).toContain("Created");
    expect(await readFile(join(home, "Desktop/portfolio/index.html"), "utf8")).toBe(html);
    await expect(run(createFile, { path: "~/Desktop/portfolio/index.html", content: "x" })).rejects.toThrow(
      "never overwrites",
    );
    expect(await readFile(join(home, "Desktop/portfolio/index.html"), "utf8")).toBe(html);
  });

  it("won't follow a symlink out of the home folder", async () => {
    const outside = await mkdtemp(join(tmpdir(), "dostack-outside-"));
    try {
      await mkdir(join(home, "Desktop"));
      await symlink(outside, join(home, "Desktop/escape"));
      await expect(run(createFile, { path: "~/Desktop/escape/x.txt", content: "x" })).rejects.toThrow(
        "outside your home folder",
      );
      await writeFile(join(outside, "keep.txt"), "untouched");
      await expect(run(createFolder, { path: "~/Desktop/escape/new" })).rejects.toThrow();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});
