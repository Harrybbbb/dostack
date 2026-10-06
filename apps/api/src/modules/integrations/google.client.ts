import { createHash, randomBytes } from "node:crypto";
import { type GoogleService } from "@agentos/contracts";
import { z } from "zod";

/**
 * Google OAuth for the Calendar and Gmail integrations (ADR 0013): the authorization-code flow with PKCE,
 * done by the API so the client secret never reaches the browser. Each service asks only for its own
 * permissions, plus the account's email address (shown as "Acting as …").
 */
export const GOOGLE_SCOPES: Record<GoogleService, string[]> = {
  "google-calendar": ["https://www.googleapis.com/auth/calendar.events"],
  gmail: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose"],
};
const IDENTITY_SCOPES = ["openid", "email"];

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
  revokeUrl: string;
}

/** A PKCE verifier and its S256 challenge. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function authorizationUrl(
  config: GoogleOAuthConfig,
  service: GoogleService,
  state: string,
  challenge: string,
  loginHint?: string,
): string {
  const url = new URL(config.authUrl);
  const params: Record<string, string> = {
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: [...IDENTITY_SCOPES, ...GOOGLE_SCOPES[service]].join(" "),
    // A refresh token, so agents keep working after the hour an access token lasts.
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  };
  if (loginHint) params.login_hint = loginHint;
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().optional(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().default(""),
});
const userinfoSchema = z.object({ email: z.string().min(3), email_verified: z.boolean().optional() });

export type CodeExchange =
  | { ok: true; refreshToken: string; accessToken: string; scopes: string[]; email: string }
  | { ok: false; reason: "missing_permissions" | "failed" };

/**
 * Trades the code for tokens and reads the account's email. People can untick permissions on Google's
 * consent screen, so a connection without every scope the service needs is refused rather than stored.
 */
export async function exchangeCode(
  config: GoogleOAuthConfig,
  service: GoogleService,
  code: string,
  verifier: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CodeExchange> {
  let token: z.infer<typeof tokenSchema>;
  try {
    const response = await fetchImpl(config.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
        grant_type: "authorization_code",
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return { ok: false, reason: "failed" };
    const parsed = tokenSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success || !parsed.data.refresh_token) return { ok: false, reason: "failed" };
    token = parsed.data;
  } catch {
    return { ok: false, reason: "failed" };
  }
  const granted = token.scope.split(/\s+/).filter(Boolean);
  if (!GOOGLE_SCOPES[service].every((scope) => granted.includes(scope))) {
    // Don't keep a token that can't do the job; let Google forget it too.
    await revokeToken(config, token.refresh_token!, fetchImpl);
    return { ok: false, reason: "missing_permissions" };
  }
  const email = await accountEmail(config, token.access_token, fetchImpl);
  if (!email) return { ok: false, reason: "failed" };
  return { ok: true, refreshToken: token.refresh_token!, accessToken: token.access_token, scopes: granted, email };
}

async function accountEmail(
  config: GoogleOAuthConfig,
  accessToken: string,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  try {
    const response = await fetchImpl(config.userinfoUrl, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const parsed = userinfoSchema.safeParse(await response.json().catch(() => undefined));
    return parsed.success ? parsed.data.email : null;
  } catch {
    return null;
  }
}

/** Whether a stored refresh token still works (Google answers with a fresh access token). */
export async function checkRefreshToken(
  config: Pick<GoogleOAuthConfig, "clientId" | "clientSecret" | "tokenUrl">,
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const response = await fetchImpl(config.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
      signal: AbortSignal.timeout(15_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Best effort: disconnecting also tells Google to forget the grant. */
export async function revokeToken(
  config: Pick<GoogleOAuthConfig, "revokeUrl">,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  try {
    await fetchImpl(config.revokeUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // The token is deleted on our side either way.
  }
}
