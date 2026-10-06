import { z } from "zod";
import { agentActorSchema } from "./agents";
import { pageSchema } from "./pagination";

// ─── Integrations ───────────────────────────────────────────────────────────

export const integrationProviderSchema = z.enum(["GITHUB", "GOOGLE_CALENDAR", "GMAIL"]);
export type IntegrationProvider = z.infer<typeof integrationProviderSchema>;

/**
 * Google services people connect, each with its own sign-in and permissions (ADR 0013), by the slug used in
 * URLs (`/integrations/google-calendar`, `/integrations/gmail`).
 */
export const GOOGLE_SERVICES = {
  "google-calendar": "GOOGLE_CALENDAR",
  gmail: "GMAIL",
} as const satisfies Record<string, IntegrationProvider>;
export const googleServiceSchema = z.enum(["google-calendar", "gmail"]);
export type GoogleService = z.infer<typeof googleServiceSchema>;

/** Where the browser goes to sign in with Google and grant access. */
export const googleAuthorizeResponseSchema = z.object({ url: z.url() });
export type GoogleAuthorizeResponse = z.infer<typeof googleAuthorizeResponseSchema>;

/**
 * How a Google sign-in ended, as the `?google=` query parameter on the integration page after Google
 * sends the person back. Codes only: the page shows the words.
 */
export const googleConnectResultSchema = z.enum([
  "connected",
  "denied",
  "missing_permissions",
  "expired",
  "failed",
  "not_configured",
]);
export type GoogleConnectResult = z.infer<typeof googleConnectResultSchema>;

export const integrationSchema = z.object({
  provider: integrationProviderSchema,
  status: z.enum(["CONNECTED", "INVALID"]),
  /** The account the token belongs to, e.g. a GitHub login or a Google email address. */
  accountLogin: z.string(),
  /** Last characters of the stored token. The token itself is never returned. */
  tokenHint: z.string(),
  connectedBy: agentActorSchema.nullable(),
  lastCheckedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type Integration = z.infer<typeof integrationSchema>;
export const integrationListSchema = z.object({ items: z.array(integrationSchema) });

export const connectGitHubRequestSchema = z.strictObject({
  token: z
    .string()
    .trim()
    .min(20, "That doesn't look like a GitHub token.")
    .max(255)
    .regex(/^(gh[pousr]_|github_pat_)[A-Za-z0-9_]+$/, "Use a GitHub token starting with github_pat_ or ghp_."),
});
export type ConnectGitHubRequest = z.infer<typeof connectGitHubRequestSchema>;

// ─── Runtime (what the workers can do right now) ────────────────────────────

/** `missing`: no key set · `unchecked`: set, not used yet · `ok`: last call worked · `rejected`: the provider refused the key. */
export const providerStatusSchema = z.enum(["missing", "unchecked", "ok", "rejected"]);
export type ProviderStatus = z.infer<typeof providerStatusSchema>;

export const workerRuntimeSchema = z.object({
  openai: z.boolean(),
  typesafe: z.boolean(),
  openaiStatus: providerStatusSchema.optional(),
  typesafeStatus: providerStatusSchema.optional(),
  /** Capabilities usable on that worker, e.g. ["GENERAL", "DESKTOP", "CLAUDE_CODE"]. */
  capabilities: z.array(z.string()),
});
export type WorkerRuntime = z.infer<typeof workerRuntimeSchema>;

export const runtimeSummarySchema = z.object({
  workers: z.number().int().min(0),
  openai: z.boolean(),
  typesafe: z.boolean(),
  openaiStatus: providerStatusSchema,
  typesafeStatus: providerStatusSchema,
  capabilities: z.array(z.string()),
});
export type RuntimeSummary = z.infer<typeof runtimeSummarySchema>;

// ─── Audit log ──────────────────────────────────────────────────────────────

export const auditEntrySchema = z.object({
  id: z.uuid(),
  actor: agentActorSchema.nullable(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.iso.datetime(),
});
export type AuditEntry = z.infer<typeof auditEntrySchema>;
export const auditListSchema = pageSchema(auditEntrySchema);

// ─── Dev mailbox ────────────────────────────────────────────────────────────

export const devEmailSchema = z.object({
  id: z.uuid(),
  to: z.string(),
  subject: z.string(),
  text: z.string(),
  createdAt: z.iso.datetime(),
});
export const devEmailListSchema = z.object({ items: z.array(devEmailSchema) });
export type DevEmail = z.infer<typeof devEmailSchema>;
