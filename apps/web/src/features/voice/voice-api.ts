import { approvalListSchema, createRunRequestSchema, runSchema } from "@agentos/contracts";
import { sendRunMessage } from "@/features/runs/api/queries";
import { apiGet, apiRequest } from "@/lib/api/client";
import { type VoiceApi } from "./dispatcher";

export const workspacePath = (workspaceId: string) => `/v1/workspaces/${workspaceId}`;
const base = workspacePath;

/** What voice commands do, as API calls (shared by the in-app voice and the Mac app's notch). */
export const voiceApi: VoiceApi = {
  runStatus: async (workspaceId, runId) => {
    const run = await apiGet(`${base(workspaceId)}/runs/${runId}`, runSchema);
    return { status: run.status, agent: { id: run.agent.id, name: run.agent.name } };
  },
  sendMessage: async (workspaceId, runId, text, options) => {
    await sendRunMessage(workspaceId, runId, {
      text: text.slice(0, 2_000),
      source: "VOICE",
      ...(options?.continue && { continue: true }),
    });
  },
  startRun: async (workspaceId, agentId, objective, followUpOf, timing) => {
    // No agent named: DoStack hands the request to the best fit (ADR 0016).
    const run = await apiRequest(
      agentId ? `${base(workspaceId)}/agents/${agentId}/runs` : `${base(workspaceId)}/runs`,
      {
        method: "POST",
        body: createRunRequestSchema.parse({
          objective: objective.slice(0, 4_000),
          idempotencyKey: crypto.randomUUID(),
          source: "VOICE",
          ...(followUpOf && { followUpOf }),
          ...(timing && { timing }),
        }),
        schema: runSchema,
      },
    );
    return { id: run.id, agent: { id: run.agent.id, name: run.agent.name } };
  },
  pendingApproval: async (workspaceId, runId) => {
    const page = await apiGet(
      `${base(workspaceId)}/approvals?status=PENDING&runId=${runId}&limit=100`,
      approvalListSchema,
    );
    const oldest = page.items.at(-1);
    return oldest ? { id: oldest.id, summary: oldest.summary } : null;
  },
  decide: async (workspaceId, approvalId, decision) => {
    await apiRequest(`${base(workspaceId)}/approvals/${approvalId}/${decision}`, { method: "POST", body: {} });
  },
  cancelRun: async (workspaceId, runId) => {
    await apiRequest(`/v1/workspaces/${workspaceId}/runs/${runId}/cancel`, { method: "POST", schema: runSchema });
  },
};
