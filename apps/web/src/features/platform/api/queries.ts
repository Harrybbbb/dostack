"use client";

import {
  auditListSchema,
  type ConnectGitHubRequest,
  devEmailListSchema,
  googleAuthorizeResponseSchema,
  type GoogleService,
  integrationListSchema,
  integrationSchema,
} from "@agentos/contracts";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiRequest } from "@/lib/api/client";

const ws = (workspaceId: string) => `/v1/workspaces/${workspaceId}`;

export const platformKeys = {
  integrations: (workspaceId: string) => ["workspaces", workspaceId, "integrations"] as const,
};

export function useIntegrations(workspaceId: string | undefined) {
  return useQuery({
    queryKey: platformKeys.integrations(workspaceId ?? "none"),
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }) => apiGet(`${ws(workspaceId!)}/integrations`, integrationListSchema, { signal }),
  });
}

export function useConnectGitHub(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: ConnectGitHubRequest) =>
      apiRequest(`${ws(workspaceId)}/integrations/github`, { method: "PUT", body, schema: integrationSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: platformKeys.integrations(workspaceId) }),
  });
}

export function useCheckGitHub(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest(`${ws(workspaceId)}/integrations/github/check`, { method: "POST", schema: integrationSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: platformKeys.integrations(workspaceId) }),
  });
}

/** Asks the API for Google's consent page for this service; the caller sends the browser there. */
export function useAuthorizeGoogle(workspaceId: string, service: GoogleService) {
  return useMutation({
    mutationFn: () =>
      apiRequest(`${ws(workspaceId)}/integrations/${service}/authorize`, {
        method: "POST",
        schema: googleAuthorizeResponseSchema,
      }),
  });
}

export function useCheckGoogle(workspaceId: string, service: GoogleService) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest(`${ws(workspaceId)}/integrations/${service}/check`, { method: "POST", schema: integrationSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: platformKeys.integrations(workspaceId) }),
  });
}

export function useDisconnectGoogle(workspaceId: string, service: GoogleService) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest(`${ws(workspaceId)}/integrations/${service}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: platformKeys.integrations(workspaceId) }),
  });
}

export function useDisconnectGitHub(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest(`${ws(workspaceId)}/integrations/github`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: platformKeys.integrations(workspaceId) }),
  });
}

export function useAuditLog(workspaceId: string | undefined, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ["workspaces", workspaceId ?? "none", "audit"],
    enabled: Boolean(workspaceId) && enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      apiGet(
        `${ws(workspaceId!)}/audit?limit=25${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`,
        auditListSchema,
        {
          signal,
        },
      ),
    getNextPageParam: (page) => page.nextCursor,
  });
}

export function useDevMailbox() {
  return useQuery({
    queryKey: ["dev", "mailbox"],
    queryFn: ({ signal }) => apiGet("/v1/dev/mailbox", devEmailListSchema, { signal }),
    refetchInterval: 5_000,
    retry: false,
  });
}
