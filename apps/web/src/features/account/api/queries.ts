"use client";

import {
  meSchema,
  RESUME_MAX_BYTES,
  resumeContentType,
  resumeSchema,
  resumeStateSchema,
  RESUME_TYPES,
  sessionListSchema,
} from "@agentos/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiRequest, ApiRequestError } from "@/lib/api/client";

export const accountKeys = {
  me: ["me"] as const,
  sessions: ["me", "sessions"] as const,
  resume: ["me", "resume"] as const,
};

export function useMe() {
  return useQuery({ queryKey: accountKeys.me, queryFn: ({ signal }) => apiGet("/v1/me", meSchema, { signal }) });
}

export function useSessions() {
  return useQuery({
    queryKey: accountKeys.sessions,
    queryFn: ({ signal }) => apiGet("/v1/me/sessions?limit=100", sessionListSchema, { signal }),
  });
}

export function useRevokeSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) => apiRequest(`/v1/me/sessions/${sessionId}`, { method: "DELETE" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: accountKeys.sessions }),
  });
}

// ─── Resume (ADR 0014) ─────────────────────────────────────────────────────

/** The person's resume, or null when they haven't uploaded one. */
export function useResume() {
  return useQuery({
    queryKey: accountKeys.resume,
    queryFn: async ({ signal }) => (await apiGet("/v1/me/resume", resumeStateSchema, { signal })).resume,
  });
}

/** Why a file can't be a resume, checked before uploading; null when it can. */
export function resumeFileProblem(file: File): string | null {
  if (!resumeContentType(file.name))
    return `Use a ${Object.values(RESUME_TYPES).join(", ")} file (.pdf, .docx or .txt).`;
  if (file.size === 0) return "The file is empty.";
  if (file.size > RESUME_MAX_BYTES) return "Use a file of at most 5 MB.";
  return null;
}

function base64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(new ApiRequestError("The file couldn't be read.", null, "RESUME_FILE"));
    reader.readAsDataURL(file);
  });
}

/** Uploads (or replaces) the resume. Runs that paused to ask for it continue, so their views refresh. */
export function useUploadResume() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (file: File) => {
      const contentType = resumeContentType(file.name);
      if (!contentType) throw new ApiRequestError("Use a PDF, Word (.docx) or text file.", null, "RESUME_FILE");
      return apiRequest("/v1/me/resume", {
        method: "PUT",
        body: { fileName: file.name, contentType, data: await base64(file) },
        schema: resumeSchema,
      });
    },
    onSuccess: (resume) => {
      queryClient.setQueryData(accountKeys.resume, resume);
      if (resume.resumedRuns) {
        void queryClient.invalidateQueries({
          predicate: (query) =>
            query.queryKey[0] === "workspaces" && ["runs", "approvals"].includes(String(query.queryKey[2])),
        });
      }
    },
  });
}

export function useRemoveResume() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest("/v1/me/resume", { method: "DELETE" }),
    onSuccess: () => queryClient.setQueryData(accountKeys.resume, null),
  });
}
