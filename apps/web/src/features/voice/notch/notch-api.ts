import {
  agentListSchema,
  approvalListSchema,
  runEventSchema,
  runSchema,
  taskListSchema,
  workspaceListSchema,
} from "@agentos/contracts";
import { readStoredWorkspaceId } from "@/features/workspaces/current-workspace";
import { apiGet, isUnauthenticated } from "@/lib/api/client";
import { voiceApi, workspacePath as base } from "../voice-api";
import { type NotchApi } from "./notch-controller";

export const notchApi: NotchApi = {
  ...voiceApi,
  agents: async (workspaceId) => {
    const page = await apiGet(`${base(workspaceId)}/agents?status=ACTIVE&sort=updated&limit=100`, agentListSchema);
    return page.items.map((agent) => ({ id: agent.id, name: agent.name }));
  },
  run: async (workspaceId, runId) => {
    const run = await apiGet(`${base(workspaceId)}/runs/${runId}`, runSchema);
    return {
      status: run.status,
      agent: { id: run.agent.id, name: run.agent.name },
      summary: run.summary,
      errorSummary: run.errorSummary,
    };
  },
  pendingApprovals: async (workspaceId) => {
    const page = await apiGet(`${base(workspaceId)}/approvals?status=PENDING&limit=20`, approvalListSchema);
    return page.items.map((approval) => ({
      id: approval.id,
      runId: approval.runId,
      summary: approval.summary,
      kind: approval.kind,
      agentName: approval.agentName,
      requestedAt: approval.requestedAt,
    }));
  },
  latestAnswer: async (workspaceId, runId) => {
    const tasks = await apiGet(`${base(workspaceId)}/runs/${runId}/tasks`, taskListSchema);
    const done = tasks.items.filter((task) => task.status === "SUCCEEDED" && task.output);
    return done.at(-1)?.output ?? null;
  },
  pendingApprovalDetails: async (workspaceId, runId) => {
    const page = await apiGet(
      `${base(workspaceId)}/approvals?status=PENDING&runId=${runId}&limit=100`,
      approvalListSchema,
    );
    const oldest = page.items.at(-1);
    return oldest ? { id: oldest.id, summary: oldest.summary, kind: oldest.kind } : null;
  },
  follow: (workspaceId, runId, afterSequence, onEvent) => {
    // Server-sent events replay the run after `afterSequence` and resume after drops (Last-Event-ID).
    let last = afterSequence;
    const source = new EventSource(`${base(workspaceId)}/runs/${runId}/stream?afterSequence=${afterSequence}`);
    source.addEventListener("run-event", (message) => {
      let raw: unknown;
      try {
        raw = JSON.parse((message as MessageEvent<string>).data);
      } catch {
        return;
      }
      const parsed = runEventSchema.safeParse(raw);
      if (!parsed.success || parsed.data.sequence <= last) return;
      last = parsed.data.sequence;
      onEvent(parsed.data);
    });
    source.addEventListener("end", () => source.close());
    return () => source.close();
  },
};

/**
 * The workspace the notch talks to: the one chosen in DoStack's window (shared storage), else the first.
 * Null when the person isn't signed in or has no workspace. Read fresh on every press, so signing in or
 * switching workspaces in the window applies at once.
 */
export async function currentWorkspaceId(): Promise<string | null> {
  try {
    const page = await apiGet("/v1/workspaces?limit=100", workspaceListSchema);
    const stored = readStoredWorkspaceId();
    return (page.items.find((workspace) => workspace.id === stored) ?? page.items[0])?.id ?? null;
  } catch (error) {
    if (isUnauthenticated(error)) return null;
    throw error;
  }
}
