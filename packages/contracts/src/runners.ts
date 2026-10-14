import { z } from "zod";
import { agentActorSchema } from "./agents";

/** Capabilities that act on a person's machine and can run on a local runner. */
export const RUNNER_CAPABILITIES = ["DESKTOP", "CLAUDE_CODE", "BROWSER"] as const;
export const runnerCapabilitySchema = z.enum(RUNNER_CAPABILITIES);
export type RunnerCapability = z.infer<typeof runnerCapabilitySchema>;

/** Tools a runner executes per capability. `git_diff` is internal (used for jev reviews), not shown to models. */
export const RUNNER_TOOLS: Record<RunnerCapability, readonly string[]> = {
  DESKTOP: [
    "list_running_apps",
    "open_app",
    "set_volume",
    "open_url",
    "play_youtube",
    "list_notes",
    "read_note",
    "create_note",
    "list_reminders",
    "create_reminder",
    "create_folder",
    "create_file",
    "open_in_app",
    "list_folder",
    "find_files",
    "read_file",
    "move_to_trash",
    "take_screenshot",
    "run_applescript",
    // Windows (ADR 0015): the same tools except Notes, Reminders, AppleScript, the Trash and screenshots, plus PowerShell.
    "run_powershell",
  ],
  CLAUDE_CODE: ["inspect_folder", "run_claude_code", "continue_claude_code", "show_changes", "git_diff"],
  // The browser engine's operations (ADR 0014); the agent's tools (fill_from_resume, submit_form, …) map onto them.
  BROWSER: [
    "browser_open",
    "browser_read",
    "browser_click",
    "browser_fill",
    "browser_upload",
    "browser_submit",
    "browser_review",
  ],
};

/** A runner counts as online if it sent a heartbeat this recently. */
export const RUNNER_ONLINE_MS = 30_000;
/** Runner tokens start with this prefix so they're recognisable (and never confused with session tokens). */
export const RUNNER_TOKEN_PREFIX = "agr_";

export const registerRunnerRequestSchema = z.strictObject({
  name: z.string().trim().min(1, "Name the runner, e.g. “Harsh's MacBook”.").max(80),
});
export type RegisterRunnerRequest = z.infer<typeof registerRunnerRequestSchema>;

export const runnerSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  capabilities: z.array(z.string()),
  platform: z.string().nullable(),
  version: z.string().nullable(),
  online: z.boolean(),
  lastSeenAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
  createdBy: agentActorSchema.nullable(),
  /** Whether the caller may revoke it. */
  canRevoke: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type Runner = z.infer<typeof runnerSchema>;
export const runnerListSchema = z.object({ items: z.array(runnerSchema) });

/** Returned once at registration. The token can't be retrieved again. */
export const registeredRunnerSchema = z.object({
  runner: runnerSchema,
  token: z.string().startsWith(RUNNER_TOKEN_PREFIX),
});

// ─── Runner protocol (authenticated with the runner token) ──────────────────

export const runnerHeartbeatSchema = z.strictObject({
  capabilities: z.array(runnerCapabilitySchema).max(RUNNER_CAPABILITIES.length),
  platform: z.string().max(40),
  version: z.string().max(40),
});
export type RunnerHeartbeat = z.infer<typeof runnerHeartbeatSchema>;

export const runnerActionSchema = z.object({
  id: z.uuid(),
  runId: z.uuid(),
  capability: runnerCapabilitySchema,
  tool: z.string(),
  args: z.record(z.string(), z.unknown()),
});
export type RunnerAction = z.infer<typeof runnerActionSchema>;

export const runnerProgressSchema = z.strictObject({
  lines: z
    .array(z.object({ kind: z.enum(["text", "tool"]), text: z.string().max(2_000) }))
    .min(1)
    .max(50),
});
export type RunnerProgress = z.infer<typeof runnerProgressSchema>;

export const runnerResultSchema = z.strictObject({
  ok: z.boolean(),
  output: z.string().max(100_000).optional(),
  error: z.string().max(2_000).optional(),
});
export type RunnerResult = z.infer<typeof runnerResultSchema>;
