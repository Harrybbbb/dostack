import { redactInternals, type RunEvent } from "@agentos/contracts";

/**
 * Run events as people see them. The database keeps the full internal log (tool names, arguments,
 * routing, model checks) for operators; nothing here exposes it. Every event leaving the API — the
 * events endpoint and the live stream — goes through this projection.
 *
 * - Internal-only events (routing, model checks, logs, coding-assistant output) are dropped.
 * - Tool calls become `action.started` / `action.finished` with a plain-language summary
 *   ("Open youtube.com"), never the tool name or arguments.
 * - Every other payload is rebuilt from an allowlist of fields.
 */
type Row = { sequence: number; type: string; taskId: string | null; payload: unknown; createdAt: Date };

/** Text fields are redacted again on the way out, which also covers events stored before redaction existed. */
const text = (value: unknown, max = 4_000) =>
  typeof value === "string" ? redactInternals(value).slice(0, max) : undefined;

function project(type: string, p: Record<string, unknown>): { type: string; payload: Record<string, unknown> } | null {
  switch (type) {
    case "run.created":
      return { type, payload: {} };
    case "run.status": {
      const reason = text(p.reason, 500);
      return { type, payload: { to: p.to, ...(reason && { reason }) } };
    }
    case "plan.created": {
      const tasks = Array.isArray(p.tasks) ? p.tasks : [];
      return {
        type,
        payload: {
          tasks: tasks
            .filter((t): t is Record<string, unknown> => typeof t === "object" && t !== null)
            .map((t) => ({ key: String(t.key ?? ""), title: text(t.title, 200) ?? "" })),
        },
      };
    }
    case "task.status":
      return { type, payload: { key: p.key, to: p.to } };
    case "model.message":
      return { type, payload: { text: text(p.text, 2_000) ?? "" } };
    case "tool.call":
      return { type: "action.started", payload: { text: text(p.summary, 300) || "Work on the task" } };
    case "tool.result":
      return {
        type: "action.finished",
        payload: { text: text(p.summary, 300) || "Work on the task", ok: p.ok === true },
      };
    case "approval.requested":
      return { type, payload: { approvalId: p.approvalId, summary: text(p.summary, 300) ?? "" } };
    case "approval.resolved":
      return { type, payload: { approvalId: p.approvalId, status: p.status } };
    case "run.summary":
      return { type, payload: { text: text(p.text) ?? "" } };
    case "run.error":
      return { type, payload: { message: text(p.message, 1_000) ?? "" } };
    case "run.agent_picked":
      // Which agent took a request that named none; jev's confidence stays internal.
      return { type: "run.agent", payload: { name: typeof p.name === "string" ? p.name.slice(0, 200) : "" } };
    case "user.message":
      // The person's own words, shown back to the run's viewers; who sent it stays in the audit log.
      return {
        type,
        payload: {
          text: typeof p.text === "string" ? p.text.slice(0, 2_000) : "",
          source: p.source === "VOICE" ? "VOICE" : "TYPED",
        },
      };
    default:
      // run.routed, review.result, log, claude_code.output, memory.recalled, plan.extended, and anything
      // added later: internal.
      return null;
  }
}

export function toPublicEvent(row: Row): RunEvent | null {
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  const projected = project(row.type, typeof payload === "object" ? payload : {});
  if (!projected) return null;
  return {
    sequence: row.sequence,
    type: projected.type,
    taskId: row.taskId,
    payload: projected.payload,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Approval details people may see, with friendly labels. Anything else (scripts, session ids, raw arguments,
 * fields added later) stays internal — including on approvals stored before a tool changed what it shows.
 */
const APPROVAL_FIELDS: Record<string, string> = {
  app: "App",
  link: "Link",
  search: "Search",
  browser: "Browser",
  title: "Title",
  folder: "Folder",
  due: "Due",
  notes: "Notes",
  body: "Text",
  repository: "Repository",
  pullRequest: "Pull request",
  verdict: "Decision",
  comment: "Comment",
  lineComments: "Line comments",
  folderPath: "Folder",
  file: "File",
  // Moving to the Trash (ADR 0017 amendment): every item that will go.
  items: "Items",
  instructions: "Instructions",
  // Gmail and Google Calendar (ADR 0013): exactly what will be sent or scheduled.
  to: "To",
  cc: "Cc",
  subject: "Subject",
  attendees: "Guests",
  when: "When",
  location: "Where",
  // Browser work and job applications (ADR 0014): where, which button, and every answer.
  page: "Page",
  button: "Button",
  previous: "Applied before",
  changed: "Changed per your note",
  check: "Please check",
  answers: "Answers",
  resume: "Resume",
};
const VERDICTS: Record<string, string> = { APPROVE: "Approve", REQUEST_CHANGES: "Request changes", COMMENT: "Comment" };

export function publicApprovalDetails(details: unknown): Record<string, unknown> {
  if (typeof details !== "object" || details === null) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details as Record<string, unknown>)) {
    const label = APPROVAL_FIELDS[key];
    if (!label || value === undefined || value === null || value === "") continue;
    out[label] = key === "verdict" && typeof value === "string" ? (VERDICTS[value] ?? value) : value;
  }
  return out;
}

/** Free text on runs and steps (summaries, errors, outputs) as people see it. */
export const publicText = (value: string | null): string | null => (value === null ? null : redactInternals(value));
