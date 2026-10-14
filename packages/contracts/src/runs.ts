import { z } from "zod";
import { agentActorSchema } from "./agents";
import { pageQuerySchema, pageSchema } from "./pagination";

// ─── Statuses and transitions ───────────────────────────────────────────────

export const RUN_STATUSES = [
  "QUEUED",
  "PLANNING",
  "RUNNING",
  "WAITING_FOR_APPROVAL",
  "SUCCEEDED",
  "FAILED",
  "CANCEL_REQUESTED",
  "CANCELLED",
  "TIMED_OUT",
] as const;
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ["SUCCEEDED", "FAILED", "CANCELLED", "TIMED_OUT"];
export const isTerminalRunStatus = (status: RunStatus) => TERMINAL_RUN_STATUSES.includes(status);

/**
 * Allowed run transitions. Enforced by the API and the worker before every status write. A finished run
 * moves again only when the person continues it (a message with `continue`, ADR 0017): a succeeded or
 * failed run is queued once more and the worker adds a follow-up step. Cancelled and timed-out runs never
 * move again; retrying means a new run.
 */
const RUN_TRANSITIONS: Record<RunStatus, readonly RunStatus[]> = {
  QUEUED: ["PLANNING", "RUNNING", "CANCELLED", "CANCEL_REQUESTED", "FAILED", "TIMED_OUT"],
  PLANNING: ["RUNNING", "WAITING_FOR_APPROVAL", "FAILED", "CANCEL_REQUESTED", "CANCELLED", "TIMED_OUT", "SUCCEEDED"],
  RUNNING: ["WAITING_FOR_APPROVAL", "SUCCEEDED", "FAILED", "CANCEL_REQUESTED", "CANCELLED", "TIMED_OUT"],
  WAITING_FOR_APPROVAL: ["RUNNING", "CANCELLED", "CANCEL_REQUESTED", "FAILED", "TIMED_OUT"],
  CANCEL_REQUESTED: ["CANCELLED", "FAILED", "TIMED_OUT", "SUCCEEDED"],
  SUCCEEDED: ["QUEUED"],
  FAILED: ["QUEUED"],
  CANCELLED: [],
  TIMED_OUT: [],
};

export function canTransitionRun(from: RunStatus, to: RunStatus): boolean {
  return RUN_TRANSITIONS[from].includes(to);
}

export const TASK_STATUSES = [
  "PENDING",
  "READY",
  "RUNNING",
  "WAITING_FOR_APPROVAL",
  "SUCCEEDED",
  "FAILED",
  "SKIPPED",
  "CANCELLED",
  "TIMED_OUT",
] as const;
export const taskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof taskStatusSchema>;
export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = [
  "SUCCEEDED",
  "FAILED",
  "SKIPPED",
  "CANCELLED",
  "TIMED_OUT",
];

// ─── Capabilities (ADR 0005) ────────────────────────────────────────────────

export const CAPABILITIES = ["GENERAL", "DESKTOP", "GITHUB", "CLAUDE_CODE", "CALENDAR", "EMAIL", "BROWSER"] as const;
export const capabilitySchema = z.enum(CAPABILITIES);
export type Capability = z.infer<typeof capabilitySchema>;

/** Plain-language descriptions; also the routing criteria given to jev. */
export const CAPABILITY_INFO: Record<Capability, { label: string; description: string }> = {
  GENERAL: {
    label: "Answer",
    description: "Answer, explain, plan, or write text using the model alone. No access to apps, GitHub, or code.",
  },
  DESKTOP: {
    label: "Desktop",
    description:
      "Operate apps on the user's computer (a Mac or a Windows PC): open apps, websites, files and folders, change the volume, create or read notes and reminders (Mac), and automate apps with scripts.",
  },
  GITHUB: {
    label: "GitHub",
    description:
      "Work with the connected GitHub account: read pull requests and diffs, review them, and post comments.",
  },
  CLAUDE_CODE: {
    label: "Claude Code",
    description:
      "Any software change in a code folder: give Claude Code the coding task, follow its work, and review the result. DoStack never writes code itself.",
  },
  CALENDAR: {
    label: "Calendar",
    description:
      "The user's Google Calendar: see what's scheduled, find free time, add events, invite people, reschedule or cancel meetings.",
  },
  EMAIL: {
    label: "Email",
    description: "The user's Gmail: search and read email, summarize the inbox, draft replies, and send email.",
  },
  BROWSER: {
    label: "Browser",
    description:
      "Work inside web pages in a real browser: open a page, read it, click through it and fill in or submit forms. Also finding companies and their open jobs and applying to them with the person's resume, start to finish.",
  },
};

// ─── Requests ───────────────────────────────────────────────────────────────

export const createRunRequestSchema = z.strictObject({
  objective: z.string().trim().min(1, "Describe what the agent should do.").max(4_000, "Use at most 4,000 characters."),
  /** Optional client key: repeating a create with the same key returns the original run. */
  idempotencyKey: z
    .string()
    .regex(/^[A-Za-z0-9._:-]{1,128}$/, "Use up to 128 letters, digits, or . _ : -")
    .optional(),
  /** How the objective was given. Spoken ones may contain misheard words, which the agent allows for. */
  source: z.enum(["TYPED", "VOICE"]).optional(),
  /** A finished run of the same workspace this one continues (e.g. answering its question). */
  followUpOf: z.uuid().optional(),
  /**
   * Spoken requests: how long the client had been listening, and how long ago the person stopped
   * speaking, when it sent this. Only used to measure latency (kept in the internal event log).
   */
  timing: z
    .strictObject({
      sinceListeningMs: z.number().int().min(0).max(86_400_000),
      sinceSpeechEndMs: z.number().int().min(0).max(600_000),
    })
    .optional(),
});
export type CreateRunRequest = z.infer<typeof createRunRequestSchema>;

export const runListQuerySchema = pageQuerySchema.extend({
  status: z.enum([...RUN_STATUSES, "ACTIVE", "ALL"]).default("ALL"),
  agentId: z.uuid().optional(),
});
export type RunListQuery = z.infer<typeof runListQuerySchema>;

export const runEventsQuerySchema = z.object({
  /** Return events with a sequence greater than this (0 = from the start). */
  afterSequence: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
export type RunEventsQuery = z.infer<typeof runEventsQuerySchema>;

export const resolveApprovalRequestSchema = z
  // Long enough for the person's own text to use in a form answer or email.
  .strictObject({ note: z.string().trim().max(4_000, "Use at most 4,000 characters.").optional() })
  .optional()
  .transform((body) => body ?? {});
export type ResolveApprovalRequest = z.output<typeof resolveApprovalRequestSchema>;

export const approvalListQuerySchema = pageQuerySchema.extend({
  status: z.enum(["PENDING", "APPROVED", "REJECTED", "CANCELLED", "ALL"]).default("PENDING"),
});
export type ApprovalListQuery = z.infer<typeof approvalListQuerySchema>;

export const RUN_MESSAGE_SOURCES = ["TYPED", "VOICE"] as const;

/** Interrupting a run: tell the agent something while it works (ADR 0010). */
export const sendRunMessageRequestSchema = z.strictObject({
  text: z.string().trim().min(1, "Say what the agent should do.").max(2_000, "Use at most 2,000 characters."),
  source: z.enum(RUN_MESSAGE_SOURCES).default("TYPED"),
  /**
   * Keep going with a run that already succeeded or failed (the Mac app's voice notch, ADR 0017): it picks up
   * again with this message instead of refusing. Without it, finished runs answer 409 `RUN_FINISHED`.
   */
  continue: z.boolean().optional(),
});
export type SendRunMessageRequest = z.output<typeof sendRunMessageRequestSchema>;

// ─── Responses ──────────────────────────────────────────────────────────────

export const tokenUsageSchema = z.object({ input: z.number().int().min(0), output: z.number().int().min(0) });
export const runUsageSchema = z.object({
  openai: tokenUsageSchema.optional(),
  typesafe: tokenUsageSchema.optional(),
});
export type RunUsage = z.infer<typeof runUsageSchema>;

export const runSchema = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  agent: z.object({ id: z.uuid(), name: z.string(), version: z.number().int().positive() }),
  objective: z.string(),
  status: runStatusSchema,
  summary: z.string().nullable(),
  errorSummary: z.string().nullable(),
  /** Approvals waiting on a person right now. */
  pendingApprovals: z.number().int().min(0),
  createdBy: agentActorSchema.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
});
export type Run = z.infer<typeof runSchema>;
export const runListSchema = pageSchema(runSchema);

export const taskSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  title: z.string(),
  objective: z.string(),
  status: taskStatusSchema,
  dependsOn: z.array(z.uuid()),
  attempt: z.number().int().min(0),
  output: z.string().nullable(),
  error: z.string().nullable(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
});
export type Task = z.infer<typeof taskSchema>;
export const taskListSchema = z.object({ items: z.array(taskSchema) });

/**
 * Event types written to a run's log. Payloads are small, safe JSON:
 * - run.created { objective } · run.status { from, to, reason? } · run.routed { capability, confidence, multiStep }
 * - plan.created { tasks: [{ key, title, capability, dependsOn }] } · task.status { key, from, to, reason? }
 * - model.message { text } · tool.call { tool, args, effect } · tool.result { tool, ok, preview }
 * - approval.requested { approvalId, action, summary } · approval.resolved { approvalId, status, by? }
 * - claude_code.output { kind, text } · review.result { score, confidence, verdict } · run.summary { text }
 * - run.error { message } · log { level, message }
 * - user.message { messageId, text, source } (a person interrupted the run)
 * - memory.recalled { count } · plan.extended { key, capability } (a follow-up step for a late message); internal
 * - run.agent_picked { agentId, name, confidence } (jev chose the agent for a request that named none)
 */
export const RUN_EVENT_TYPES = [
  "run.created",
  "run.status",
  "run.routed",
  "plan.created",
  "task.status",
  "model.message",
  "tool.call",
  "tool.result",
  "approval.requested",
  "approval.resolved",
  "claude_code.output",
  "review.result",
  "run.summary",
  "run.error",
  "log",
  "user.message",
  "memory.recalled",
  "plan.extended",
  "run.agent_picked",
] as const;
export type RunEventType = (typeof RUN_EVENT_TYPES)[number];

/**
 * What clients receive. The API projects the internal log above into these (apps/api runs/public-events.ts):
 * - run.created {} · run.status { to, reason? } · plan.created { tasks: [{ key, title }] } · task.status { key, to }
 * - model.message { text } · action.started { text } · action.finished { text, ok }
 * - approval.requested { approvalId, summary } · approval.resolved { approvalId, status }
 * - run.summary { text } · run.error { message } · user.message { text, source }
 * - run.agent { name } (nobody named an agent, so DoStack handed the request to this one)
 * Internal names (tools, arguments, routing, model checks) never leave the server.
 */
export const PUBLIC_RUN_EVENT_TYPES = [
  "run.created",
  "run.status",
  "plan.created",
  "task.status",
  "model.message",
  "action.started",
  "action.finished",
  "approval.requested",
  "approval.resolved",
  "run.summary",
  "run.error",
  "user.message",
  "run.agent",
] as const;

export const runEventSchema = z.object({
  sequence: z.number().int().positive(),
  type: z.string(),
  taskId: z.uuid().nullable(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.iso.datetime(),
});
export type RunEvent = z.infer<typeof runEventSchema>;
export const runEventListSchema = z.object({ items: z.array(runEventSchema), lastSequence: z.number().int().min(0) });

export const runMessageSchema = z.object({
  id: z.uuid(),
  text: z.string(),
  source: z.enum(RUN_MESSAGE_SOURCES),
  createdAt: z.iso.datetime(),
});
export type RunMessage = z.infer<typeof runMessageSchema>;

export const APPROVAL_STATUSES = ["PENDING", "APPROVED", "REJECTED", "CANCELLED"] as const;
export const approvalSchema = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  runId: z.uuid(),
  taskId: z.uuid().nullable(),
  agentName: z.string(),
  runObjective: z.string(),
  /** What will happen, in plain language. */
  summary: z.string(),
  /** User-meaningful specifics (a note's text, a comment); never code or internal identifiers. */
  details: z.record(z.string(), z.unknown()),
  /**
   * `action`: approve or reject what the agent will do. `resume`: the agent needs the person's resume
   * (ADR 0014); uploading one approves it, and it can't be approved without one.
   */
  kind: z.enum(["action", "resume"]),
  status: z.enum(APPROVAL_STATUSES),
  requestedAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().nullable(),
  resolvedBy: agentActorSchema.nullable(),
  note: z.string().nullable(),
});
export type Approval = z.infer<typeof approvalSchema>;
export const approvalListSchema = pageSchema(approvalSchema);

// ─── Queue and pub/sub (shared by the API and the worker) ───────────────────

export const RUNS_QUEUE = "agentos-runs";
/** Redis channel the worker publishes new events on; SSE subscribers listen per run. */
export const runEventsChannel = (runId: string) => `agentos:run-events:${runId}`;

/**
 * Redis channel the API publishes run control signals on, so a worker reacts at once instead of at its
 * next poll: `message` (a person interrupted; abort the current model turn and read it) or `cancel`.
 */
export const RUN_CONTROL_PREFIX = "agentos:run-control:";
export const runControlChannel = (runId: string) => `${RUN_CONTROL_PREFIX}${runId}`;
export const runControlSignalSchema = z.enum(["message", "cancel"]);
export type RunControlSignal = z.infer<typeof runControlSignalSchema>;

/** Jobs that learn from finished runs (internal memory, ADR 0010). Job data: { runId }. */
export const MEMORY_QUEUE = "agentos-memory";
