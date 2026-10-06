import { decryptSecret, type PrismaClient } from "@agentos/db";
import { z } from "zod";
import { SetupError, ToolError, type ToolContext } from "../types";

/**
 * Calls Google APIs for a workspace's Calendar or Gmail connection (ADR 0013). The API stored a refresh
 * token (encrypted); this trades it for short-lived access tokens, cached until shortly before they expire.
 * A grant Google no longer honours marks the connection as not working, so the Integrations page says so.
 */
export type GoogleProvider = "GOOGLE_CALENDAR" | "GMAIL";

export interface GoogleOptions {
  prisma: Pick<PrismaClient, "integration">;
  encryptionKey: string | undefined;
  clientId: string | undefined;
  clientSecret: string | undefined;
  tokenUrl: string;
  /** Calendar (/calendar/v3) and Gmail (/gmail/v1). */
  apiUrl: string;
  fetchImpl?: typeof fetch;
}

const NAMES: Record<GoogleProvider, string> = { GOOGLE_CALENDAR: "Google Calendar", GMAIL: "Gmail" };
const API_NAMES: Record<GoogleProvider, string> = { GOOGLE_CALENDAR: "Google Calendar API", GMAIL: "Gmail API" };
const forbiddenSchema = z.object({
  error: z.object({
    status: z.string().optional(),
    errors: z.array(z.object({ reason: z.string().optional() })).optional(),
    details: z.array(z.object({ reason: z.string().optional() })).optional(),
  }),
});
const tokenSchema = z.object({ access_token: z.string().min(1), expires_in: z.number().default(3_600) });

export interface GoogleClient {
  /** Null when usable; otherwise why not, in plain language. */
  unavailableReason(workspaceId: string, provider: GoogleProvider): Promise<string | null>;
  request<T>(
    context: ToolContext,
    provider: GoogleProvider,
    path: string,
    schema: z.ZodType<T>,
    init?: { method?: string; body?: unknown },
  ): Promise<T>;
}

export function createGoogleClient(options: GoogleOptions): GoogleClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const cache = new Map<string, { token: string; expiresAt: number; source: string }>();

  async function unavailableReason(workspaceId: string, provider: GoogleProvider): Promise<string | null> {
    if (!options.clientId || !options.clientSecret || !options.encryptionKey) {
      return `${NAMES[provider]} isn't set up on this DoStack server yet.`;
    }
    const integration = await options.prisma.integration.findUnique({
      where: { workspaceId_provider: { workspaceId, provider } },
      select: { status: true },
    });
    if (!integration) return `${NAMES[provider]} isn't connected. Connect it on the Integrations page.`;
    if (integration.status !== "CONNECTED") {
      return `${NAMES[provider]} stopped working. Reconnect it on the Integrations page.`;
    }
    return null;
  }

  async function accessToken(context: ToolContext, provider: GoogleProvider, fresh = false): Promise<string> {
    const reason = await unavailableReason(context.workspaceId, provider);
    if (reason) throw new SetupError(reason);
    const integration = await options.prisma.integration.findUnique({
      where: { workspaceId_provider: { workspaceId: context.workspaceId, provider } },
      select: { id: true, encryptedToken: true },
    });
    if (!integration) throw new SetupError(`${NAMES[provider]} isn't connected. Connect it on the Integrations page.`);
    const key = `${context.workspaceId}:${provider}`;
    const cached = cache.get(key);
    // A reconnect stores a new grant: a token cached for the old one is no longer used.
    if (!fresh && cached && cached.source === integration.encryptedToken && cached.expiresAt > Date.now()) {
      return cached.token;
    }
    let refreshToken: string;
    try {
      refreshToken = decryptSecret(integration.encryptedToken, options.encryptionKey!);
    } catch {
      throw new SetupError(
        `The stored ${NAMES[provider]} connection can't be read. Reconnect it on the Integrations page.`,
      );
    }
    let response: Response;
    try {
      response = await fetchImpl(options.tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: options.clientId!,
          client_secret: options.clientSecret!,
          refresh_token: refreshToken,
          grant_type: "refresh_token",
        }),
        signal: AbortSignal.any([context.signal, AbortSignal.timeout(15_000)]),
      });
    } catch {
      throw new ToolError(context.signal.aborted ? "The run was stopped." : "Couldn't reach Google.");
    }
    if (response.status === 400 || response.status === 401) {
      const error = z.object({ error: z.string() }).safeParse(await response.json().catch(() => undefined));
      if (error.success && error.data.error === "invalid_grant") {
        // Revoked, expired (unused for months, or 7 days for an app in testing mode), or password changed.
        await options.prisma.integration.update({ where: { id: integration.id }, data: { status: "INVALID" } });
        cache.delete(key);
        throw new SetupError(
          `Google no longer lets DoStack use ${NAMES[provider]}. Reconnect it on the Integrations page.`,
        );
      }
      // invalid_client and the like: the server's OAuth client, not this connection.
      throw new SetupError(
        `DoStack's Google sign-in setup was rejected by Google (check GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).`,
      );
    }
    if (!response.ok) throw new ToolError("Google is having trouble right now. Try again shortly.");
    const parsed = tokenSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new ToolError("Google returned something unexpected.");
    cache.set(key, {
      token: parsed.data.access_token,
      expiresAt: Date.now() + Math.max(60, parsed.data.expires_in - 120) * 1000,
      source: integration.encryptedToken,
    });
    return parsed.data.access_token;
  }

  async function request<T>(
    context: ToolContext,
    provider: GoogleProvider,
    path: string,
    schema: z.ZodType<T>,
    init: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const token = await accessToken(context, provider, attempt > 0);
      let response: Response;
      try {
        response = await fetchImpl(`${options.apiUrl.replace(/\/$/, "")}${path}`, {
          method: init.method ?? "GET",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
            ...(init.body !== undefined && { "content-type": "application/json" }),
          },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
          signal: AbortSignal.any([context.signal, AbortSignal.timeout(30_000)]),
        });
      } catch {
        throw new ToolError(context.signal.aborted ? "The run was stopped." : "Couldn't reach Google.");
      }
      // An access token can be revoked before it expires: get a fresh one once.
      if (response.status === 401 && attempt === 0) continue;
      if (response.status === 401) {
        throw new SetupError(`Google no longer accepts DoStack's access to ${NAMES[provider]}. Reconnect it.`);
      }
      if (response.status === 403) await forbidden(context, provider, response);
      if (response.status === 404 || response.status === 410)
        throw new ToolError("Not found in Google (it may have been deleted).");
      if (response.status === 429) throw new ToolError("Google is rate limiting requests. Try again in a minute.");
      if (!response.ok) throw new ToolError(`Google responded with HTTP ${response.status}.`);
      if (response.status === 204) return schema.parse(undefined);
      const parsed = schema.safeParse(await response.json().catch(() => undefined));
      if (!parsed.success) throw new ToolError("Google returned something unexpected.");
      return parsed.data;
    }
  }

  /**
   * Google says why it refused in a reason code (the API turned off, a permission not granted, a rate
   * limit). Each needs a different fix, so each gets its own message; the code goes to the run's internal
   * log for operators. Google's own message text is never shown.
   */
  async function forbidden(context: ToolContext, provider: GoogleProvider, response: Response): Promise<never> {
    const body = forbiddenSchema.safeParse(await response.json().catch(() => undefined));
    const reasons = body.success
      ? [
          ...(body.data.error.errors ?? []).map((e) => e.reason),
          ...(body.data.error.details ?? []).map((d) => d.reason),
          body.data.error.status,
        ].filter((r): r is string => Boolean(r))
      : [];
    await context
      .emit("log", {
        level: "warn",
        message: `Google refused a ${NAMES[provider]} request: ${reasons.join(", ") || "no reason given"}`,
      })
      .catch(() => undefined);
    const has = (...codes: string[]) => codes.some((code) => reasons.includes(code));
    if (has("accessNotConfigured", "SERVICE_DISABLED")) {
      throw new SetupError(
        `The ${API_NAMES[provider]} is turned off in DoStack's Google Cloud project. Whoever set up DoStack needs to enable it (Google Cloud Console → APIs & Services → Library → ${API_NAMES[provider]} → Enable), then try again.`,
      );
    }
    if (has("insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT")) {
      throw new SetupError(
        `${NAMES[provider]} was connected without a permission DoStack needs. Reconnect it on the Integrations page and keep every box ticked.`,
      );
    }
    if (
      has("rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "dailyLimitExceeded", "RATE_LIMIT_EXCEEDED")
    ) {
      throw new ToolError("Google is limiting how fast DoStack can make requests. Try again in a minute.");
    }
    if (has("forbiddenForNonOrganizer")) throw new ToolError("Only the event's organizer can change that.");
    throw new ToolError(`Google refused this ${NAMES[provider]} request.`);
  }

  return { unavailableReason, request };
}
