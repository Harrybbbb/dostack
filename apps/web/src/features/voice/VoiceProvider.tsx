"use client";

import {
  agentListSchema,
  approvalListSchema,
  createRunRequestSchema,
  matchesHotkey,
  runSchema,
  VOICE_HOTKEY,
  voiceStatusSchema,
} from "@agentos/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { toaster } from "@/components/feedback/toaster";
import { runKeys, sendRunMessage } from "@/features/runs/api/queries";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { apiGet, apiRequest } from "@/lib/api/client";
import { type VoiceApi } from "./dispatcher";
import { VoiceController, type VoiceSnapshot } from "./voice-controller";
import { VoiceIsland } from "./VoiceIsland";

interface VoiceContextValue extends VoiceSnapshot {
  /** False when this DoStack has no speech recognition set up (the microphone is hidden then). */
  available: boolean;
  start: VoiceController["start"];
  stop(): void;
  /** Starts (or stops) listening to any agent: people name the agent as they speak (the voice shortcut). */
  toggleAnyAgent(): void;
  /** The shortcut's label on this computer ("⌃⌥⌘D" or "Ctrl+Alt+Space"). */
  shortcut: string;
}

const VoiceContext = createContext<VoiceContextValue | null>(null);

export function useVoice(): VoiceContextValue {
  const value = use(VoiceContext);
  if (!value) throw new Error("useVoice must be used inside VoiceProvider");
  return value;
}

const base = (workspaceId: string) => `/v1/workspaces/${workspaceId}`;

const api: VoiceApi = {
  runStatus: async (workspaceId, runId) => {
    const run = await apiGet(`${base(workspaceId)}/runs/${runId}`, runSchema);
    return { status: run.status, agent: { id: run.agent.id, name: run.agent.name } };
  },
  sendMessage: async (workspaceId, runId, text) => {
    await sendRunMessage(workspaceId, runId, { text: text.slice(0, 2_000), source: "VOICE" });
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

const isMac = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** The voice shortcut as people on this computer press it; the Mac's until the browser says otherwise. */
function useShortcutLabel(): string {
  return useSyncExternalStore(
    () => () => undefined,
    () => (isMac() ? VOICE_HOTKEY.mac.label : VOICE_HOTKEY.windows.label),
    () => VOICE_HOTKEY.mac.label,
  );
}

/**
 * Voice commands across the app (ADR 0010). One listening session at a time, kept alive while people move
 * between pages: starting a run by voice opens it, and everything said afterwards steers that run live.
 */
export function VoiceProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [controller] = useState(() => new VoiceController(api));
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getServerSnapshot);
  const availability = useQuery({
    queryKey: ["voice", "status"],
    queryFn: ({ signal }) => apiGet("/v1/voice", voiceStatusSchema, { signal }),
    staleTime: 5 * 60_000,
    retry: false,
  });

  useEffect(() => {
    controller.setHandlers({
      onOutcome: (outcome, target) => {
        if (outcome.kind === "ignored") return;
        void queryClient.invalidateQueries({ queryKey: runKeys.all(target.workspaceId) });
        if (outcome.kind === "started") router.push(`/runs/${outcome.runId}`);
        if (outcome.kind === "stopped") {
          toaster.info({ title: "Stopping the run", description: "Say what to do next to start a new one." });
        }
        if (outcome.kind === "decided") {
          toaster.success({
            title: outcome.decision === "approve" ? "Approved" : "Rejected",
            description: outcome.summary,
          });
        }
      },
      onError: (title, description) => toaster.error({ title, description }),
    });
    return () => controller.setHandlers(null);
  }, [controller, queryClient, router]);

  // Leaving the signed-in app ends the session and releases the microphone.
  useEffect(() => () => controller.dispose(), [controller]);

  const available = availability.data?.available === true;
  const { current: workspace } = useCurrentWorkspace();
  const workspaceId = workspace?.id;
  const shortcut = useShortcutLabel();

  const toggleAnyAgent = useCallback(() => {
    if (!available || !workspaceId) return;
    if (controller.getSnapshot().status !== "idle") return controller.stop();
    void queryClient
      .fetchQuery({
        queryKey: ["workspaces", workspaceId, "agents", "voice"],
        queryFn: ({ signal }) =>
          apiGet(`${base(workspaceId)}/agents?status=ACTIVE&sort=updated&limit=100`, agentListSchema, { signal }),
        staleTime: 60_000,
      })
      .then(
        (page) => {
          if (page.items.length === 0) {
            toaster.info({ title: "No agents yet", description: "Create an agent first, then talk to it." });
            return;
          }
          const agents = page.items.map((a) => ({ id: a.id, name: a.name }));
          // With one agent there's nobody else to name.
          void controller.start({ workspaceId, agent: agents.length === 1 ? agents[0]! : null, agents });
        },
        () => toaster.error({ title: "Couldn't start listening", description: "Try again in a moment." }),
      );
  }, [available, workspaceId, controller, queryClient]);

  // The voice shortcut, anywhere in the app (the `dostack hotkey` launcher does the same outside it).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || !matchesHotkey(event, (isMac() ? VOICE_HOTKEY.mac : VOICE_HOTKEY.windows).keys)) return;
      event.preventDefault();
      toggleAnyAgent();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleAnyAgent]);

  const value = useMemo<VoiceContextValue>(
    () => ({
      ...snapshot,
      available,
      start: (target) => controller.start(target),
      stop: () => controller.stop(),
      toggleAnyAgent,
      shortcut,
    }),
    [snapshot, available, controller, toggleAnyAgent, shortcut],
  );

  return (
    <VoiceContext value={value}>
      {children}
      <VoiceIsland />
    </VoiceContext>
  );
}
