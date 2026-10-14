"use client";

import {
  approvalListSchema,
  approvalSchema,
  type CreateRunRequest,
  runEventSchema,
  runListSchema,
  type RunListQuery,
  runMessageSchema,
  runSchema,
  type SendRunMessageRequest,
  taskListSchema,
  type RunEvent,
} from "@agentos/contracts";
import { z } from "zod";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { apiGet, apiRequest } from "@/lib/api/client";

const base = (workspaceId: string) => `/v1/workspaces/${workspaceId}`;

export const runKeys = {
  all: (workspaceId: string) => ["workspaces", workspaceId, "runs"] as const,
  list: (workspaceId: string, status: RunListQuery["status"], agentId?: string) =>
    ["workspaces", workspaceId, "runs", "list", status, agentId ?? null] as const,
  detail: (workspaceId: string, runId: string) => ["workspaces", workspaceId, "runs", runId] as const,
  approvals: (workspaceId: string) => ["workspaces", workspaceId, "approvals"] as const,
};

export function useRuns(workspaceId: string | undefined, status: RunListQuery["status"], agentId?: string) {
  return useInfiniteQuery({
    queryKey: runKeys.list(workspaceId ?? "none", status, agentId),
    enabled: Boolean(workspaceId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: "25", status });
      if (agentId) params.set("agentId", agentId);
      if (pageParam) params.set("cursor", pageParam);
      return apiGet(`${base(workspaceId!)}/runs?${params}`, runListSchema, { signal });
    },
    getNextPageParam: (page) => page.nextCursor,
    placeholderData: keepPreviousData,
    // Lists show live statuses; the inspector streams, lists just refresh.
    refetchInterval: 5_000,
  });
}

/** A workspace's approval requests. The nav badge and the inbox share this cache entry. */
export function useApprovals(
  workspaceId: string | undefined,
  status: "PENDING" | "ALL",
  { refetchInterval = 5_000 }: { refetchInterval?: number } = {},
) {
  return useQuery({
    queryKey: [...runKeys.approvals(workspaceId ?? "none"), status],
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }) =>
      apiGet(`${base(workspaceId!)}/approvals?status=${status}&limit=100`, approvalListSchema, { signal }),
    refetchInterval,
  });
}

export function useRun(workspaceId: string | undefined, runId: string) {
  return useQuery({
    queryKey: runKeys.detail(workspaceId ?? "none", runId),
    enabled: Boolean(workspaceId),
    // A finished run can pick up again (continued by voice, ADR 0017); the page notices within seconds.
    refetchInterval: 5_000,
    queryFn: ({ signal }) => apiGet(`${base(workspaceId!)}/runs/${runId}`, runSchema, { signal }),
  });
}

export function useRunTasks(workspaceId: string | undefined, runId: string) {
  return useQuery({
    queryKey: [...runKeys.detail(workspaceId ?? "none", runId), "tasks"],
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }) => apiGet(`${base(workspaceId!)}/runs/${runId}/tasks`, taskListSchema, { signal }),
  });
}

export function useRunApprovals(workspaceId: string | undefined, runId: string) {
  return useQuery({
    queryKey: [...runKeys.detail(workspaceId ?? "none", runId), "approvals"],
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }) =>
      apiGet(`${base(workspaceId!)}/approvals?status=ALL&runId=${runId}&limit=100`, approvalListSchema, { signal }),
  });
}

export function useCreateRun(workspaceId: string, agentId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateRunRequest) =>
      apiRequest(`${base(workspaceId)}/agents/${agentId}/runs`, { method: "POST", body, schema: runSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: runKeys.all(workspaceId) }),
  });
}

export function useCancelRun(workspaceId: string, runId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest(`${base(workspaceId)}/runs/${runId}/cancel`, { method: "POST", schema: runSchema }),
    onSuccess: (run) => {
      queryClient.setQueryData(runKeys.detail(workspaceId, runId), run);
      void queryClient.invalidateQueries({ queryKey: runKeys.all(workspaceId) });
    },
  });
}

export const sendRunMessageResponseSchema = z.object({ message: runMessageSchema, run: runSchema });

/** Interrupts a run with new instructions; the agent picks them up within a moment. */
export function sendRunMessage(workspaceId: string, runId: string, body: SendRunMessageRequest) {
  return apiRequest(`${base(workspaceId)}/runs/${runId}/messages`, {
    method: "POST",
    body,
    schema: sendRunMessageResponseSchema,
  });
}

export function useSendRunMessage(workspaceId: string, runId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SendRunMessageRequest) => sendRunMessage(workspaceId, runId, body),
    onSuccess: ({ run }) => {
      queryClient.setQueryData(runKeys.detail(workspaceId, runId), run);
      void queryClient.invalidateQueries({ queryKey: runKeys.detail(workspaceId, runId) });
    },
  });
}

export function useResolveApproval(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      approvalId,
      decision,
      note,
    }: {
      approvalId: string;
      decision: "approve" | "reject";
      note?: string;
    }) =>
      apiRequest(`${base(workspaceId)}/approvals/${approvalId}/${decision}`, {
        method: "POST",
        body: note ? { note } : {},
        schema: approvalSchema,
      }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: runKeys.all(workspaceId) });
      void queryClient.invalidateQueries({ queryKey: runKeys.approvals(workspaceId) });
    },
  });
}

export type StreamState = "connecting" | "live" | "ended" | "reconnecting";

/**
 * Follows a run's events over SSE. The browser's EventSource reconnects on
 * its own and resends Last-Event-ID, so the server replays anything missed.
 * `onEvent` fires for each new event (deduplicated by sequence). Mount one
 * per run (key the component by run id) so state starts fresh. The server
 * ends the stream once the run finishes; when `running` turns true again (a
 * finished run continued by voice, ADR 0017), it follows on from there.
 */
export function useRunEvents(
  workspaceId: string | undefined,
  runId: string,
  onEvent?: (event: RunEvent) => void,
  running = true,
) {
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [state, setState] = useState<StreamState>("connecting");
  const handle = useEffectEvent((event: RunEvent) => onEvent?.(event));
  const last = useRef(0);
  const ended = useRef(false);

  useEffect(() => {
    if (!workspaceId || (ended.current && !running)) return;
    ended.current = false;
    const source = new EventSource(`${base(workspaceId)}/runs/${runId}/stream?afterSequence=${last.current}`);
    source.onopen = () => setState("live");
    source.addEventListener("run-event", (message) => {
      const parsed = runEventSchema.safeParse(JSON.parse((message as MessageEvent<string>).data));
      if (!parsed.success || parsed.data.sequence <= last.current) return;
      last.current = parsed.data.sequence;
      setEvents((current) => [...current, parsed.data]);
      handle(parsed.data);
    });
    source.addEventListener("end", () => {
      ended.current = true;
      setState("ended");
      source.close();
    });
    source.onerror = () => setState((current) => (current === "ended" ? current : "reconnecting"));
    return () => source.close();
  }, [workspaceId, runId, running]);

  return { events, state };
}
