import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DecisionModel } from "../../models/types";
import { type CapabilityDefinition, type Tool, type ToolContext } from "../types";
import { createClaudeCodeCapability, describeToolUse, explainClaudeError } from "./claude-code.capability";
import { parseRoots, resolveFolder } from "./folders";

/** A stand-in for the `claude` CLI that streams like `-p --output-format stream-json` and edits a file. */
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("9.9.9 (Claude Code)"); process.exit(0); }
const mode = process.env.FAKE_CLAUDE_MODE || "ok";
const out = (o) => console.log(JSON.stringify(o));
out({ type: "system", subtype: "init", session_id: "sess-1234-abcd" });
if (mode === "signin") {
  out({ type: "assistant", message: { content: [{ type: "text", text: "Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead" }] } });
  out({ type: "result", subtype: "success", is_error: false, result: "Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead", session_id: "sess-1234-abcd" });
  process.exit(1);
}
if (mode === "hang") { setInterval(() => {}, 1000); return; }
fs.writeFileSync("hello.txt", "hello from fake claude\\n");
out({ type: "assistant", message: { content: [{ type: "text", text: "I'll add hello.txt." }, { type: "tool_use", name: "Write", input: { file_path: "hello.txt" } }] } });
const leaked = ["OPENAI_API_KEY", "DATABASE_URL", "TYPESAFE_API_KEY"].filter((k) => process.env[k]);
out({ type: "result", subtype: "success", is_error: false, num_turns: 2, session_id: "sess-1234-abcd",
  result: "Added hello.txt. resume=" + (args.includes("--resume") ? args[args.indexOf("--resume") + 1] : "none") + " leaked=" + (leaked.join(",") || "none") + " anthropic=" + (process.env.ANTHROPIC_API_KEY ? "set" : "unset") });
`;

describe("Claude Code capability", () => {
  let root: string;
  let repo: string;
  let bin: string;
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const usage: unknown[] = [];

  const context = (signal = new AbortController().signal): ToolContext => ({
    runId: "r",
    taskId: "t",
    workspaceId: "w",
    signal,
    emit: async (type, payload) => void events.push({ type, payload }),
    recordUsage: async (_provider, value) => void usage.push(value),
  });

  const tool = (capability: CapabilityDefinition, name: string) =>
    capability.tools.find((t) => t.name === name) as unknown as Tool<Record<string, unknown>>;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "agentos-cc-"));
    repo = join(root, "project");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q"], { cwd: repo });
    writeFileSync(join(repo, "README.md"), "# Project\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["-c", "user.email=a@b.c", "-c", "user.name=t", "commit", "-qm", "init"], { cwd: repo });
    bin = join(root, "fake-claude");
    writeFileSync(bin, FAKE_CLAUDE);
    chmodSync(bin, 0o755);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const make = (decision: DecisionModel | null = null, extra: { timeoutMs?: number; anthropicApiKey?: string } = {}) =>
    createClaudeCodeCapability({
      bin,
      roots: [root],
      timeoutMs: extra.timeoutMs ?? 20_000,
      allowedTools: [],
      anthropicApiKey: extra.anthropicApiKey,
      decision,
    });

  describe("folders", () => {
    it("defaults to the home folder and expands ~", () => {
      expect(parseRoots(undefined)).toHaveLength(1);
      expect(parseRoots("~/code, /tmp")[1]).toBe("/tmp");
    });

    it("only allows existing directories inside a root, following symlinks", async () => {
      expect(await resolveFolder(repo, [root])).toContain("project");
      await expect(resolveFolder("relative/path", [root])).rejects.toThrow(/full path/);
      await expect(resolveFolder(join(root, "missing"), [root])).rejects.toThrow(/doesn't exist/);
      await expect(resolveFolder(tmpdir(), [root])).rejects.toThrow(/isn't allowed/);
      const escape = join(root, "escape");
      symlinkSync(tmpdir(), escape);
      await expect(resolveFolder(escape, [root])).rejects.toThrow(/isn't allowed/);
    });
  });

  it("is available when the CLI answers --version, and unavailable otherwise", async () => {
    expect(await make().unavailableReason({ workspaceId: "w" })).toBeNull();
    const missing = createClaudeCodeCapability({
      bin: join(root, "nope"),
      roots: [root],
      timeoutMs: 1000,
      allowedTools: [],
      decision: null,
    });
    expect(await missing.unavailableReason({ workspaceId: "w" })).toMatch(/isn't installed/);
  });

  it("marks only the Claude Code runs as outward actions", () => {
    const effects = Object.fromEntries(make().tools.map((t) => [t.name, t.effect]));
    expect(effects).toEqual({
      inspect_folder: "read",
      run_claude_code: "outward",
      continue_claude_code: "outward",
      show_changes: "read",
      review_changes: "read",
    });
  });

  it("runs Claude Code, streams its progress, and reports changes without leaking DoStack secrets", async () => {
    process.env.OPENAI_API_KEY = "sk-should-not-leak";
    process.env.FAKE_CLAUDE_MODE = "ok";
    events.length = 0;
    try {
      const result = await tool(make(null, { anthropicApiKey: "ak" }), "run_claude_code").execute(
        { path: repo, prompt: "Add hello.txt" },
        context(),
      );
      expect(result).toContain("Claude Code finished (session sess-1234-abcd, 2 turns)");
      expect(result).toContain("leaked=none");
      expect(result).toContain("anthropic=set");
      expect(result).toContain("New files:\nhello.txt");
      expect(result).toContain('continue_claude_code with sessionId "sess-1234-abcd"');
      expect(events.map((e) => e.payload.text)).toEqual(["I'll add hello.txt.", "Write hello.txt"]);
    } finally {
      delete process.env.OPENAI_API_KEY;
      rmSync(join(repo, "hello.txt"), { force: true });
    }
  });

  it("resumes a previous session", async () => {
    process.env.FAKE_CLAUDE_MODE = "ok";
    const result = await tool(make(), "continue_claude_code").execute(
      { path: repo, sessionId: "sess-1234-abcd", prompt: "Also add tests" },
      context(),
    );
    expect(result).toContain("resume=sess-1234-abcd");
    rmSync(join(repo, "hello.txt"), { force: true });
  });

  it("explains sign-in problems instead of reporting success", async () => {
    process.env.FAKE_CLAUDE_MODE = "signin";
    await expect(tool(make(), "run_claude_code").execute({ path: repo, prompt: "x" }, context())).rejects.toThrow(
      /Set ANTHROPIC_API_KEY/,
    );
  });

  it("stops Claude Code when the run is cancelled", async () => {
    process.env.FAKE_CLAUDE_MODE = "hang";
    const controller = new AbortController();
    const pending = tool(make(), "run_claude_code").execute({ path: repo, prompt: "x" }, context(controller.signal));
    setTimeout(() => controller.abort(), 200);
    await expect(pending).rejects.toThrow(/stopped/);
  });

  it("refuses folders outside the allowed roots", async () => {
    await expect(tool(make(), "run_claude_code").execute({ path: tmpdir(), prompt: "x" }, context())).rejects.toThrow(
      /isn't allowed/,
    );
  });

  it("shows the diff and asks jev to review it", async () => {
    writeFileSync(join(repo, "README.md"), "# Project\n\nUpdated.\n");
    try {
      const diff = await tool(make(), "show_changes").execute({ path: repo }, context());
      expect(diff).toContain("M README.md");
      expect(diff).toContain("+Updated.");

      expect(await tool(make(), "review_changes").execute({ path: repo, objective: "x" }, context())).toContain(
        "jev isn't configured",
      );

      const decision: DecisionModel = {
        ask: async () => ({
          answers: {
            meets_objective: { type: "score", score: 1.8, probabilities: {}, confidence: 0.9 },
            risky: { type: "noul", noul: 0.1 },
          },
          usage: { input: 50, output: 5 },
        }),
      };
      events.length = 0;
      const review = await tool(make(decision), "review_changes").execute(
        { path: repo, objective: "Update the README" },
        context(),
      );
      expect(review).toContain("jev review: pass.");
      expect(events[0]).toMatchObject({ type: "review.result", payload: { verdict: "pass", check: "code changes" } });
      expect(usage).toContainEqual({ input: 50, output: 5 });
    } finally {
      execFileSync("git", ["checkout", "README.md"], { cwd: repo });
    }
  });

  it("describes tool uses and errors plainly", () => {
    expect(describeToolUse("Edit", { file_path: "src/a.ts" })).toBe("Edit src/a.ts");
    expect(describeToolUse("Bash", { command: "npm test" })).toBe("Bash npm test");
    expect(explainClaudeError("Invalid API key")).toMatch(/ANTHROPIC_API_KEY/);
    expect(explainClaudeError("disk full")).toBe("Claude Code reported an error: disk full");
  });
});
