import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type DecisionModel, ModelError } from "../../models/types";
import { type CapabilityDefinition, defineTool, ToolError, type ToolContext, truncate } from "../types";
import { resolveFolder } from "./folders";
import { childEnv, runCommand } from "./process";

export interface ClaudeCodeOptions {
  bin: string;
  roots: string[];
  timeoutMs: number;
  model?: string;
  allowedTools: string[];
  anthropicApiKey?: string;
  decision: DecisionModel | null;
  /**
   * Reads a folder's diff for review. Defaults to running git locally; the
   * runner dispatcher swaps in one that asks the machine holding the code.
   */
  readDiff?: (path: string, context: ToolContext) => Promise<{ diff: string; untracked: string }>;
}

const resultSchema = z.object({
  type: z.literal("result"),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  session_id: z.string().optional(),
  num_turns: z.number().optional(),
});
const assistantSchema = z.object({
  type: z.literal("assistant"),
  message: z.object({
    content: z.array(
      z.union([
        z.object({ type: z.literal("text"), text: z.string() }),
        z.object({
          type: z.literal("tool_use"),
          name: z.string(),
          input: z.record(z.string(), z.unknown()).optional(),
        }),
        z.object({ type: z.string() }).loose(),
      ]),
    ),
  }),
});

/** One readable line for a Claude Code tool call, e.g. "Edit src/app.ts". */
export function describeToolUse(name: string, input: Record<string, unknown> = {}): string {
  const target = input.file_path ?? input.path ?? input.pattern ?? input.command ?? input.url ?? "";
  return `${name}${target ? ` ${truncate(String(target), 200)}` : ""}`;
}

/** Turns Claude Code's own failures into actionable messages. */
export function explainClaudeError(text: string): string {
  if (/subscription access|Use an Anthropic API key|Invalid API key|not logged in|Please run \/login/i.test(text)) {
    return "Claude Code can't sign in on the worker machine. Set ANTHROPIC_API_KEY in .env (it is passed only to Claude Code) or sign in to Claude Code there, then try again.";
  }
  return `Claude Code reported an error: ${truncate(text, 500)}`;
}

async function git(folder: string, args: string[], signal: AbortSignal): Promise<string | null> {
  try {
    const result = await runCommand("git", args, { cwd: folder, timeoutMs: 30_000, signal, maxOutput: 100_000 });
    return result.code === 0 ? result.stdout : null;
  } catch {
    return null;
  }
}

/** Reads a folder's diff with git on this machine (inside the allowed roots). */
export function createClaudeCodeLocalDiff(roots: string[]) {
  return async (path: string, context: ToolContext): Promise<{ diff: string; untracked: string }> => {
    const folder = await resolveFolder(path, roots);
    return {
      diff: (await git(folder, ["diff"], context.signal)) ?? "",
      untracked: (await git(folder, ["ls-files", "--others", "--exclude-standard"], context.signal)) ?? "",
    };
  };
}

export function createClaudeCodeCapability(options: ClaudeCodeOptions): CapabilityDefinition {
  let available: Promise<string | null> | undefined;

  const localReadDiff = createClaudeCodeLocalDiff(options.roots);

  async function runClaude(
    folder: string,
    prompt: string,
    resume: string | undefined,
    context: ToolContext,
  ): Promise<string> {
    const args = ["-p", prompt, "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits"];
    if (resume) args.push("--resume", resume);
    if (options.model) args.push("--model", options.model);
    if (options.allowedTools.length) args.push("--allowedTools", ...options.allowedTools);

    let final: z.infer<typeof resultSchema> | undefined;
    const pending: Promise<void>[] = [];
    const result = await runCommand(options.bin, args, {
      cwd: folder,
      timeoutMs: options.timeoutMs,
      signal: context.signal,
      env: childEnv({ ANTHROPIC_API_KEY: options.anthropicApiKey }),
      onLine: (line) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          return;
        }
        const done = resultSchema.safeParse(parsed);
        if (done.success) {
          final = done.data;
          return;
        }
        const assistant = assistantSchema.safeParse(parsed);
        if (!assistant.success) return;
        for (const block of assistant.data.message.content) {
          if (block.type === "text" && "text" in block && typeof block.text === "string" && block.text.trim()) {
            pending.push(context.emit("claude_code.output", { kind: "text", text: truncate(block.text.trim(), 600) }));
          } else if (block.type === "tool_use" && "name" in block && typeof block.name === "string") {
            const input = "input" in block ? (block.input as Record<string, unknown> | undefined) : undefined;
            pending.push(
              context.emit("claude_code.output", { kind: "tool", text: describeToolUse(block.name, input) }),
            );
          }
        }
      },
    });
    await Promise.all(pending);

    if (!final) {
      throw new ToolError(
        result.code === 0
          ? "Claude Code finished without a result."
          : explainClaudeError(result.stderr || "it exited unexpectedly"),
      );
    }
    if (final.is_error) throw new ToolError(explainClaudeError(final.result ?? ""));
    const resultText = final.result ?? "";
    // The CLI reports some sign-in problems as an ordinary answer.
    if (/subscription access|Use an Anthropic API key/i.test(resultText))
      throw new ToolError(explainClaudeError(resultText));

    const stat = await git(folder, ["diff", "--stat"], context.signal);
    const untracked = await git(folder, ["ls-files", "--others", "--exclude-standard"], context.signal);
    return [
      `Claude Code finished${final.session_id ? ` (session ${final.session_id}` : ""}${final.num_turns ? `, ${final.num_turns} turns)` : final.session_id ? ")" : ""}.`,
      "Its report:",
      truncate(resultText || "(no report)", 4_000),
      stat?.trim() ? `\nChanged files:\n${truncate(stat.trim(), 2_000)}` : "\nNo tracked files changed.",
      untracked?.trim() ? `New files:\n${truncate(untracked.trim(), 1_000)}` : "",
      final.session_id ? `\nUse continue_claude_code with sessionId "${final.session_id}" to follow up.` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  const inspectFolder = defineTool({
    name: "inspect_folder",
    description: "Look at a code folder before delegating: its files, git status, and README.",
    schema: z.object({ path: z.string().min(1).max(500) }),
    effect: "read",
    describe: ({ path }) => ({ summary: `Look at the project in ${path}`, details: { folder: path } }),
    execute: async ({ path }, context) => {
      const folder = await resolveFolder(path, options.roots);
      const entries = (await readdir(folder, { withFileTypes: true }))
        .filter((e) => !e.name.startsWith(".") || e.name === ".github")
        .slice(0, 60)
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
      const status = await git(folder, ["status", "--short", "--branch"], context.signal);
      const readme = await readFile(join(folder, "README.md"), "utf8").catch(() => "");
      return [
        `Folder: ${folder}`,
        `Entries: ${entries.join(", ") || "(empty)"}`,
        status !== null ? `Git status:\n${truncate(status.trim() || "clean", 1_500)}` : "Not a git repository.",
        readme ? `README (start):\n${truncate(readme, 1_500)}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
    },
  });

  const runClaudeCode = defineTool({
    name: "run_claude_code",
    description:
      "Give Claude Code a coding task in a folder. It edits files there itself. Write a complete, specific prompt: the goal, constraints, and how to verify.",
    schema: z.object({ path: z.string().min(1).max(500), prompt: z.string().min(1).max(20_000) }),
    effect: "outward",
    describe: ({ path, prompt }) => ({
      summary: `Make code changes in ${path}`,
      details: { folder: path, instructions: prompt },
    }),
    execute: async ({ path, prompt }, context) =>
      runClaude(await resolveFolder(path, options.roots), prompt, undefined, context),
  });

  const continueClaudeCode = defineTool({
    name: "continue_claude_code",
    description:
      "Send a follow-up instruction to a previous Claude Code session in the same folder (e.g. to fix review findings).",
    schema: z.object({
      path: z.string().min(1).max(500),
      sessionId: z.string().regex(/^[A-Za-z0-9-]{8,100}$/),
      prompt: z.string().min(1).max(20_000),
    }),
    effect: "outward",
    describe: ({ path, prompt }) => ({
      summary: `Continue the code changes in ${path}`,
      details: { folder: path, instructions: prompt },
    }),
    execute: async ({ path, prompt, sessionId }, context) =>
      runClaude(await resolveFolder(path, options.roots), prompt, sessionId, context),
  });

  const showChanges = defineTool({
    name: "show_changes",
    description: "Show the current git diff and status of a folder, to review what Claude Code changed.",
    schema: z.object({ path: z.string().min(1).max(500) }),
    effect: "read",
    describe: ({ path }) => ({ summary: `Look at the changes in ${path}`, details: { folder: path } }),
    execute: async ({ path }, context) => {
      const folder = await resolveFolder(path, options.roots);
      const status = await git(folder, ["status", "--short"], context.signal);
      if (status === null) return "Not a git repository, so changes can't be shown.";
      const diff = (await git(folder, ["diff"], context.signal)) ?? "";
      return `Status:\n${status.trim() || "clean"}\n\nDiff:\n${truncate(diff.trim() || "(no tracked changes)", 7_000)}`;
    },
  });

  const reviewChanges = defineTool({
    name: "review_changes",
    description:
      "Have jev (TypeSafe System One) judge the folder's current diff against the coding objective: how well it is met and whether anything risky was changed.",
    schema: z.object({ path: z.string().min(1).max(500), objective: z.string().min(1).max(4_000) }),
    effect: "read",
    describe: ({ path }) => ({ summary: `Review the changes in ${path}`, details: { folder: path } }),
    execute: async ({ path, objective }, context) => {
      if (!options.decision)
        return "jev isn't configured (TYPESAFE_API_KEY), so review the diff yourself with show_changes.";
      const { diff, untracked } = await (options.readDiff ?? localReadDiff)(path, context);
      if (!diff.trim() && !untracked.trim()) return "There are no changes to review.";
      try {
        const { answers, usage } = await options.decision.ask(
          { objective, diff: truncate(diff, 12_000), new_files: truncate(untracked, 2_000) },
          {
            meets_objective: {
              type: "score",
              instructions: "How well do these code changes accomplish the objective?",
              criteria: {
                "0": "Not addressed or broken",
                "1": "Partly done or has clear problems",
                "2": "Fully done and sound",
              },
            },
            risky: {
              type: "noul",
              instructions:
                "Do the changes include risky or unrelated edits, such as secrets, deleted or weakened tests, CI or deployment changes, or large unrelated rewrites?",
              criteria: { true: "Contains risky or unrelated changes", false: "Focused on the objective" },
            },
          },
        );
        await context.recordUsage("typesafe", usage);
        const score = answers.meets_objective;
        const risky = answers.risky;
        const verdict =
          score?.type === "score" && score.score >= 1.5 && !(risky?.type === "noul" && risky.noul >= 0.5)
            ? "pass"
            : "needs work";
        await context.emit("review.result", {
          check: "code changes",
          verdict,
          score: score?.type === "score" ? score.score : null,
          confidence: score?.type === "score" ? score.confidence : null,
          risky: risky?.type === "noul" ? risky.noul : null,
        });
        return [
          `jev review: ${verdict}.`,
          score?.type === "score"
            ? `Objective score ${score.score.toFixed(2)} of 2 (confidence ${Math.round(score.confidence * 100)}%).`
            : "",
          risky?.type === "noul" ? `Risky/unrelated changes probability: ${Math.round(risky.noul * 100)}%.` : "",
        ]
          .filter(Boolean)
          .join(" ");
      } catch (error) {
        throw new ToolError(error instanceof ModelError ? error.message : "The review failed.");
      }
    },
  });

  return {
    id: "CLAUDE_CODE",
    instructions: [
      "You supervise Claude Code; you never write code yourself.",
      "1. Identify the folder from the task or the agent description (ask in your answer if it's unclear) and inspect it.",
      "2. Give Claude Code one clear, complete prompt with run_claude_code.",
      "3. Review the result: show_changes, then review_changes for an independent judgment.",
      "4. If the review finds problems, use continue_claude_code with specific fixes (at most two follow-ups).",
      "5. Finish with what changed, the review verdict, and anything the user should check. Never claim tests passed unless Claude Code said so.",
    ].join("\n"),
    tools: [inspectFolder, runClaudeCode, continueClaudeCode, showChanges, reviewChanges],
    unavailableReason: () => {
      available ??= runCommand(options.bin, ["--version"], {
        cwd: options.roots[0] ?? process.cwd(),
        timeoutMs: 15_000,
        signal: new AbortController().signal,
      })
        .then((r) => (r.code === 0 ? null : "Claude Code isn't working on the worker machine."))
        .catch(() => "Claude Code isn't installed on the worker machine.");
      return available;
    },
  };
}
