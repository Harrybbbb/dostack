"use client";

import {
  type AddMemberRequest,
  type CreateWorkspaceRequest,
  type UpdateMemberRequest,
  type UpdateWorkspaceRequest,
  workspaceListSchema,
  workspaceMemberListSchema,
  workspaceMemberSchema,
  workspaceSchema,
} from "@agentos/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiRequest } from "@/lib/api/client";

export const workspaceKeys = {
  all: ["workspaces"] as const,
  members: (workspaceId: string) => ["workspaces", workspaceId, "members"] as const,
};

export function useWorkspaces() {
  return useQuery({
    queryKey: workspaceKeys.all,
    queryFn: ({ signal }) => apiGet("/v1/workspaces?limit=100", workspaceListSchema, { signal }),
  });
}

export function useCreateWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateWorkspaceRequest) =>
      apiRequest("/v1/workspaces", { method: "POST", body, schema: workspaceSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: workspaceKeys.all }),
  });
}

export function useMembers(workspaceId: string | undefined) {
  return useQuery({
    queryKey: workspaceKeys.members(workspaceId ?? "none"),
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }) =>
      apiGet(`/v1/workspaces/${workspaceId}/members?limit=100`, workspaceMemberListSchema, { signal }),
  });
}

export function useAddMember(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: AddMemberRequest) =>
      apiRequest(`/v1/workspaces/${workspaceId}/members`, { method: "POST", body, schema: workspaceMemberSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: workspaceKeys.members(workspaceId) }),
  });
}

export function useUpdateMember(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, ...body }: UpdateMemberRequest & { userId: string }) =>
      apiRequest(`/v1/workspaces/${workspaceId}/members/${userId}`, {
        method: "PATCH",
        body,
        schema: workspaceMemberSchema,
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: workspaceKeys.members(workspaceId) }),
  });
}

export function useRemoveMember(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => apiRequest(`/v1/workspaces/${workspaceId}/members/${userId}`, { method: "DELETE" }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.members(workspaceId) });
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
    },
  });
}

/** Owner-only workspace settings. The workspace list holds the current values, so it's refreshed. */
export function useUpdateWorkspace(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateWorkspaceRequest) =>
      apiRequest(`/v1/workspaces/${workspaceId}`, { method: "PATCH", body, schema: workspaceSchema }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: workspaceKeys.all }),
  });
}
