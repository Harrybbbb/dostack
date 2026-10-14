import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Tool, type ToolContext } from "../types";
import { findFiles, listFolder, moveToTrash, readFile } from "./browse";

const fake = vi.hoisted(() => ({ home: "", trashed: [] as string[] }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => fake.home };
});
// Finder stands in: "moving to the Trash" removes the items.
vi.mock("./osascript", () => ({
  runAppleScript: vi.fn(async (_script: string, args: string[]) => {
    const { rm: remove } = await import("node:fs/promises");
    for (const path of args) await remove(path, { recursive: true });
    fake.trashed.push(...args);
    return String(args.length);
  }),
}));

let home: string;
/** The tools' own types, for calling `guard`/`describe` directly (the registry only knows `Tool<never>`). */
const readGuard = (readFile as unknown as Tool<{ path: string }>).guard!;
const trashDescribe = (moveToTrash as unknown as Tool<{ paths: string[] }>).describe;
const context = { signal: new AbortController().signal } as ToolContext;
const run = (tool: unknown, args: Record<string, unknown>) => {
  const typed = tool as Tool<Record<string, unknown>>;
  return typed.execute(typed.schema.parse(args), context);
};

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "dostack-home-"));
  fake.home = home;
  fake.trashed = [];
  // A desktop with two projects (one a repository, one holding a nested repository), files and secrets.
  await mkdir(join(home, "Desktop/dostack/.git"), { recursive: true });
  await mkdir(join(home, "Desktop/dostack/node_modules/dep/.git"), { recursive: true });
  await mkdir(join(home, "Desktop/work/api/.git"), { recursive: true });
  await mkdir(join(home, "Desktop/.hidden"), { recursive: true });
  await writeFile(join(home, "Desktop/notes.txt"), "Buy milk\nCall Ada\n");
  await writeFile(join(home, "Desktop/resume.pdf"), Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0x01]));
  await writeFile(join(home, "Desktop/work/api/README.md"), "# API\n");
  await mkdir(join(home, "Documents"), { recursive: true });
  await writeFile(join(home, "Documents/id_rsa"), "-----BEGIN KEY-----");
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("list_folder", () => {
  it("lists the Desktop by default, marking repositories and leaving hidden items out", async () => {
    const out = await run(listFolder, {});
    expect(out).toContain("~/Desktop: 2 folders (1 is a Git repository), 2 files (hidden items not shown).");
    expect(out).toContain("- dostack/ (Git repository)");
    expect(out).toContain("- work/ · modified");
    expect(out).toMatch(/- notes\.txt · 18 B · modified \d{4}-\d{2}-\d{2}/);
    expect(out).not.toContain(".hidden");
  });

  it("looks at the home folder itself, and refuses what's outside it or hidden", async () => {
    expect(await run(listFolder, { path: "~" })).toContain("~: 2 folders");
    await expect(run(listFolder, { path: "/etc" })).rejects.toThrow(/home folder/);
    await expect(run(listFolder, { path: "~/.ssh" })).rejects.toThrow(/hidden/);
    await expect(run(listFolder, { path: "~/Desktop/notes.txt" })).rejects.toThrow(/read_file/);
  });

  it("won't follow a link out of the home folder", async () => {
    await symlink(tmpdir(), join(home, "Desktop/elsewhere"));
    await expect(run(listFolder, { path: "~/Desktop/elsewhere" })).rejects.toThrow(/outside your home/);
  });
});

describe("find_files", () => {
  it("counts Git repositories, skipping node_modules and the insides of repositories", async () => {
    const out = await run(findFiles, { folder: "~/Desktop", kind: "git_repository" });
    expect(out).toContain("Found 2 Git repositories in ~/Desktop");
    expect(out).toContain("- ~/Desktop/dostack\n- ~/Desktop/work/api");
    expect(out).not.toContain("dep");
  });

  it("finds files by name or extension from the home folder down", async () => {
    expect(await run(findFiles, { extension: "pdf" })).toContain("Found 1 match in ~ ");
    expect(await run(findFiles, { name_contains: "readme" })).toContain("- ~/Desktop/work/api/README.md");
    expect(await run(findFiles, { name_contains: "zzz" })).toContain("Found no matches");
  });
});

describe("read_file", () => {
  it("reads text files", async () => {
    expect(await run(readFile, { path: "~/Desktop/notes.txt" })).toBe(
      "~/Desktop/notes.txt (18 B):\nBuy milk\nCall Ada\n",
    );
  });

  it("refuses binaries, folders, and keys or passwords before reading them", async () => {
    await expect(run(readFile, { path: "~/Desktop/resume.pdf" })).rejects.toThrow(/isn't a text file/);
    await expect(run(readFile, { path: "~/Desktop" })).rejects.toThrow(/list_folder/);
    expect(readGuard({ path: "~/Documents/id_rsa" })).toMatch(/keys/);
    expect(readGuard({ path: "~/Desktop/passwords.txt" })).toMatch(/password/);
    expect(readGuard({ path: "~/Desktop/notes.txt" })).toBeNull();
  });
});

describe("move_to_trash", () => {
  it("asks first, showing exactly what goes", () => {
    expect(moveToTrash.effect).toBe("outward");
    expect(moveToTrash.ownerCanTrust).toBeFalsy();
    expect(trashDescribe({ paths: ["~/Desktop/notes.txt"] })).toEqual({
      summary: "Move ~/Desktop/notes.txt to the Trash",
      details: { items: "~/Desktop/notes.txt" },
    });
    expect(trashDescribe({ paths: ["~/Desktop/a", "~/Desktop/b"] }).summary).toBe(
      "Move 2 items to the Trash: ~/Desktop/a, ~/Desktop/b",
    );
  });

  it("moves the items, and never a whole top-level folder or something that isn't there", async () => {
    expect(await run(moveToTrash, { paths: ["~/Desktop/notes.txt", "~/Desktop/work"] })).toBe(
      "Moved to the Trash: ~/Desktop/notes.txt, ~/Desktop/work. They can be put back from the Trash.",
    );
    expect(fake.trashed).toEqual([join(home, "Desktop/notes.txt"), join(home, "Desktop/work")]);
    await expect(run(moveToTrash, { paths: ["~/Desktop"] })).rejects.toThrow(/won't delete ~\/Desktop itself/);
    await expect(run(moveToTrash, { paths: ["~/Desktop/missing.txt"] })).rejects.toThrow(/nothing was deleted/);
    await expect(run(moveToTrash, { paths: ["~/.ssh/id_rsa"] })).rejects.toThrow(/hidden/);
  });
});
