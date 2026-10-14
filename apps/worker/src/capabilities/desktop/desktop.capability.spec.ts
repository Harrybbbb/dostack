import { z } from "zod";
import { RUNNER_TOOLS } from "@agentos/contracts";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  desktopCapability,
  desktopCapabilityFor,
  firstYouTubeResult,
  MAC_TOOLS,
  noteHtml,
  setVolume,
  VOLUME_SCRIPT,
  WINDOWS_TOOLS,
} from "./desktop.capability";
import { desktopPlatform } from "./platform";

describe("set_volume", () => {
  const tool = setVolume as unknown as {
    schema: z.ZodType;
    describe(args: unknown): { summary: string };
  };

  it("sets, nudges, mutes and unmutes, and says plainly what it will do", () => {
    expect(tool.describe({ change: "set", percent: 50 }).summary).toBe("Set the volume to 50%");
    expect(tool.describe({ change: "quieter" }).summary).toBe("Turn the volume down");
    expect(tool.describe({ change: "mute" }).summary).toBe("Mute the sound");
    expect(tool.schema.safeParse({ change: "set" }).success).toBe(false); // which percent?
    expect(tool.schema.safeParse({ change: "set", percent: 150 }).success).toBe(false);
    expect(tool.schema.safeParse({ change: "louder" }).success).toBe(true);
  });

  it("uses the same script as the local runner", () => {
    const runner = readFileSync(join(__dirname, "../../../../../cli/src/agentos_cli/runner/tools.py"), "utf8");
    expect(runner).toContain(VOLUME_SCRIPT);
  });
});

describe("desktop capability", () => {
  it("opens apps and adds notes/reminders without asking; only arbitrary scripts need approval", () => {
    const effects = Object.fromEntries(desktopCapability.tools.map((t) => [t.name, t.effect]));
    expect(effects).toEqual({
      list_running_apps: "read",
      open_app: "local",
      set_volume: "local",
      open_url: "local",
      play_youtube: "local",
      list_notes: "read",
      read_note: "read",
      create_note: "local",
      list_reminders: "read",
      create_reminder: "local",
      create_folder: "local",
      create_file: "local",
      open_in_app: "local",
      list_folder: "read",
      find_files: "read",
      read_file: "read",
      move_to_trash: "outward",
      take_screenshot: "local",
      run_applescript: "outward",
    });
  });

  it("sends the model only JSON Schema that OpenAI accepts", () => {
    // OpenAI rejects a whole request when a tool's `pattern` uses Unicode classes like \p{L}.
    for (const tool of desktopCapability.tools) {
      const schema = JSON.stringify(z.toJSONSchema(tool.schema));
      expect(schema.includes("\\\\p{"), tool.name).toBe(false);
    }
  });

  it("describes exactly what will be written (shown in the run log)", () => {
    const create = desktopCapability.tools.find((t) => t.name === "create_note")!;
    const described = (create.describe as (args: unknown) => { summary: string; details: Record<string, unknown> })({
      title: "Weekly plan",
      body: "1. Ship",
    });
    expect(described).toEqual({
      summary: "Create the note “Weekly plan”",
      details: { title: "Weekly plan", folder: "Notes (default)", body: "1. Ship" },
    });
  });

  it("escapes note content so it can't inject markup", () => {
    expect(noteHtml("<b>Hi</b>", "a & b\n<script>")).toBe(
      "<div><h1>&lt;b&gt;Hi&lt;/b&gt;</h1></div><div>a &amp; b</div><div>&lt;script&gt;</div>",
    );
  });

  it("is available on a Mac or a Windows PC", async () => {
    const reason = await desktopCapability.unavailableReason({ workspaceId: "w" });
    expect(reason).toBe(
      ["darwin", "win32"].includes(process.platform)
        ? null
        : "Desktop control needs the worker to run on a Mac or a Windows PC.",
    );
  });

  it("validates arguments before anything runs", () => {
    const reminder = desktopCapability.tools.find((t) => t.name === "create_reminder")!;
    expect(reminder.schema.safeParse({ title: "", due: "tomorrow" }).success).toBe(false);
    expect(reminder.schema.safeParse({ title: "Call mum", due: "2026-10-02T09:00" }).success).toBe(true);
  });

  it("finds the first video in YouTube's search page data", () => {
    const html =
      'var ytInitialData = {"contents":[{"videoRenderer":{"videoId":"qot0iPHozdk","thumbnail":{},"title":{"runs":[{"text":"Panther X Raga - Galat Karam (Official Music Video) \\u0026 more"}]}}},' +
      '{"videoRenderer":{"videoId":"abcdefghijk","title":{"runs":[{"text":"Second"}]}}}]}';
    expect(firstYouTubeResult(html)).toEqual({
      id: "qot0iPHozdk",
      title: "Panther X Raga - Galat Karam (Official Music Video) & more",
    });
    expect(firstYouTubeResult("<html>no results</html>")).toBeNull();
  });

  it("only opens http(s) links", () => {
    const open = desktopCapability.tools.find((t) => t.name === "open_url")!;
    expect(open.schema.safeParse({ url: "https://www.youtube.com" }).success).toBe(true);
    expect(open.schema.safeParse({ url: "file:///etc/passwd" }).success).toBe(false);
    expect(open.schema.safeParse({ url: "javascript:alert(1)" }).success).toBe(false);
  });

  it("offers exactly the tools a local runner can perform", () => {
    const names = new Set([...MAC_TOOLS, ...WINDOWS_TOOLS].map((t) => t.name));
    expect([...names].sort()).toEqual([...RUNNER_TOOLS.DESKTOP].sort());
  });

  it("never shows script code to approvers, refuses scripts that reach for secrets, and always asks before shell commands", () => {
    const script = desktopCapability.tools.find((t) => t.name === "run_applescript")! as unknown as {
      describe(a: { purpose: string; script: string }): { summary: string; details: Record<string, unknown> };
      guard(a: { script: string }): string | null;
      alwaysAsk(a: { script: string }): boolean;
    };
    expect(script.describe({ purpose: "Set the volume to 50%", script: "set volume output volume 50" })).toEqual({
      summary: "Set the volume to 50%",
      details: {},
    });
    expect(script.guard({ script: "set volume output volume 50" })).toBeNull();
    expect(script.guard({ script: 'do shell script "security find-generic-password -s x -w"' })).toMatch(/can't read/);
    expect(script.guard({ script: 'do shell script "cat ~/dostack/.env"' })).toMatch(/can't read/);
    expect(script.alwaysAsk({ script: 'do shell script "ls"' })).toBe(true);
    expect(script.alwaysAsk({ script: 'tell application "Music" to play' })).toBe(false);
  });

  it("describes web actions by where they go", () => {
    const open = desktopCapability.tools.find((t) => t.name === "open_url")! as unknown as {
      describe(a: { url: string; browser: string }): { summary: string; details: Record<string, unknown> };
    };
    expect(open.describe({ url: "https://www.youtube.com/watch?v=abc", browser: "default" }).summary).toBe(
      "Open youtube.com",
    );
  });
});

describe("desktop on Windows (ADR 0015)", () => {
  const windows = desktopCapabilityFor("windows");
  const tool = (name: string) => windows.tools.find((t) => t.name === name)!;

  it("reads platforms from Node and from runners", () => {
    expect(desktopPlatform("darwin")).toBe("mac");
    expect(desktopPlatform("win32")).toBe("windows");
    expect(desktopPlatform("Windows")).toBe("windows");
    expect(desktopPlatform("linux")).toBeNull();
    expect(desktopPlatform(null)).toBeNull();
  });

  it("has the shared tools and PowerShell, but no Notes, Reminders or AppleScript", () => {
    const effects = Object.fromEntries(windows.tools.map((t) => [t.name, t.effect]));
    expect(effects).toEqual({
      list_running_apps: "read",
      open_app: "local",
      set_volume: "local",
      open_url: "local",
      play_youtube: "local",
      create_folder: "local",
      create_file: "local",
      open_in_app: "local",
      list_folder: "read",
      find_files: "read",
      read_file: "read",
      run_powershell: "outward",
    });
    expect(windows.instructions).toContain("Windows PC");
    expect(windows.instructions).not.toContain("run_applescript");
    expect(desktopCapabilityFor("mac").instructions).toContain("Mac");
  });

  it("switches between variants by a runner's platform", () => {
    expect(desktopCapability.forPlatform!("windows")).toBe(windows);
    expect(windows.forPlatform!("darwin")).toBe(desktopCapabilityFor("mac"));
    // Runners from before Windows support only ever ran on a Mac.
    expect(windows.forPlatform!("")).toBe(desktopCapabilityFor("mac"));
  });

  it("only runs Windows actions on Windows and Mac actions on a Mac", async () => {
    const onWindows = await windows.unavailableReason({ workspaceId: "w" });
    const onMac = await desktopCapabilityFor("mac").unavailableReason({ workspaceId: "w" });
    expect(onWindows === null).toBe(process.platform === "win32");
    expect(onMac === null).toBe(process.platform === "darwin");
  });

  it("never lets the owner skip approval for PowerShell, and refuses scripts that reach for secrets", () => {
    const script = tool("run_powershell") as unknown as {
      ownerCanTrust?: boolean;
      schema: z.ZodType;
      describe(a: { purpose: string; script: string }): { summary: string; details: Record<string, unknown> };
      guard(a: { script: string }): string | null;
    };
    expect(script.ownerCanTrust).toBeFalsy();
    expect(script.describe({ purpose: "Empty the recycle bin", script: "Clear-RecycleBin -Force" })).toEqual({
      summary: "Empty the recycle bin",
      details: {},
    });
    expect(script.guard({ script: "Get-Date" })).toBeNull();
    expect(script.guard({ script: "$env:USERPROFILE" })).toBeNull();
    for (const hostile of [
      "cmdkey /list",
      "Get-ChildItem env:",
      "dir Env:",
      "[Environment]::GetEnvironmentVariables()",
      "Get-Content $env:LOCALAPPDATA\\Google\\Chrome\\User Data\\Default\\Login Data",
      "$env:OPENAI_API_KEY",
      "Get-Content ~/dostack/.env",
      "ConvertFrom-SecureString",
    ]) {
      expect(script.guard({ script: hostile }), hostile).toMatch(/can't read/);
    }
    expect(script.schema.safeParse({ purpose: "x", script: "x".repeat(8_001) }).success).toBe(false);
  });

  it("offers Windows browsers only", () => {
    const open = tool("open_url");
    expect(open.schema.safeParse({ url: "https://example.com", browser: "Microsoft Edge" }).success).toBe(true);
    expect(open.schema.safeParse({ url: "https://example.com", browser: "Safari" }).success).toBe(false);
  });

  it("sends the model only JSON Schema that OpenAI accepts", () => {
    for (const t of windows.tools) {
      expect(JSON.stringify(z.toJSONSchema(t.schema)).includes("\\\\p{"), t.name).toBe(false);
    }
  });
});
