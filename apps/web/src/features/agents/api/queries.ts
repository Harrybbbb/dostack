"use client";

import {
  agentListSchema,
  type AgentListQuery,
  agentSchema,
  agentVersionListSchema,
  type CreateAgentRequest,
  type UpdateAgentRequest,
} from "@agentos/contracts";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiRequest } from "@/lib/api/client";

type ListFilters = Pick<AgentListQuery, "status" | "sort"> & { q?: string };

export const agentKeys = {
  all: (workspaceId: string) => ["workspaces", workspaceId, "agents"] as const,
  list: (workspaceId: string, filters: ListFilters) => ["workspaces", workspaceId, "agents", "list", filters] as const,
  detail: (workspaceId: string, agentId: string) => ["workspaces", workspaceId, "agents", agentId] as const,
};

const base = (workspaceId: string) => `/v1/workspaces/${workspaceId}/agents`;

export function useAgents(workspaceId: string | undefined, filters: ListFilters) {
  return useInfiniteQuery({
    queryKey: agentKeys.list(workspaceId ?? "none", filters),
    enabled: Boolean(workspaceId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: "24", status: filters.status, sort: filters.sort });
      if (filters.q) params.set("q", filters.q);
      if (pageParam) params.set("cursor", pageParam);
      return apiGet(`${base(workspaceId!)}?${params}`, agentListSchema, { signal });
    },
    getNextPageParam: (page) => page.nextCursor,
    // Keep showing the previous results while a new search loads, instead of flashing skeletons.
    placeholderData: keepPreviousData,
  });
}

export function useAgent(workspaceId: string | undefined, agentId: string) {
  return useQuery({
    queryKey: agentKeys.detail(workspaceId ?? "none", agentId),
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }) => apiGet(`${base(workspaceId!)}/${agentId}`, agentSchema, { signal }),
  });
}

export function useAgentVersions(workspaceId: string | undefined, agentId: string) {
  return useInfiniteQuery({
    queryKey: [...agentKeys.detail(workspaceId ?? "none", agentId), "versions"],
    enabled: Boolean(workspaceId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      apiGet(
        `${base(workspaceId!)}/${agentId}/versions?limit=20${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`,
        agentVersionListSchema,
        { signal },
      ),
    getNextPageParam: (page) => page.nextCursor,
  });
}

function useAgentMutation<Vars, Result>(workspaceId: string, request: (vars: Vars) => Promise<Result>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: agentKeys.all(workspaceId) }),
  });
}

export function useCreateAgent(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateAgentRequest) =>
      apiRequest(base(workspaceId), { method: "POST", body, schema: agentSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: agentKeys.all(workspaceId) }),
  });
}

export function useUpdateAgent(workspaceId: string, agentId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateAgentRequest) =>
      apiRequest(`${base(workspaceId)}/${agentId}`, { method: "PATCH", body, schema: agentSchema }),
    onSuccess: (agent) => {
      queryClient.setQueryData(agentKeys.detail(workspaceId, agentId), agent);
      void queryClient.invalidateQueries({ queryKey: agentKeys.all(workspaceId) });
    },
  });
}

export function useArchiveAgent(workspaceId: string) {
  return useAgentMutation(workspaceId, (agentId: string) =>
    apiRequest(`${base(workspaceId)}/${agentId}`, { method: "DELETE", schema: agentSchema }),
  );
}

export function useRestoreAgent(workspaceId: string) {
  return useAgentMutation(workspaceId, (agentId: string) =>
    apiRequest(`${base(workspaceId)}/${agentId}/restore`, { method: "POST", schema: agentSchema }),
  );
}

export function useDuplicateAgent(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (agentId: string) =>
      apiRequest(`${base(workspaceId)}/${agentId}/duplicate`, { method: "POST", body: {}, schema: agentSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: agentKeys.all(workspaceId) }),
  });
}
