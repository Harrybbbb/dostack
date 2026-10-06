import { z } from "zod";

const userSchema = z.object({ login: z.string() });

export type TokenCheck = { ok: true; login: string } | { ok: false; reason: string };

/** Verifies a GitHub token by asking GitHub who it belongs to. Never logs or returns the token. */
export async function checkGitHubToken(
  apiUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TokenCheck> {
  let response: Response;
  try {
    response = await fetchImpl(`${apiUrl.replace(/\/$/, "")}/user`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "DoStack",
      },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: false, reason: "Couldn't reach GitHub. Try again." };
  }
  if (response.status === 401) return { ok: false, reason: "GitHub rejected the token. Check it hasn't expired." };
  if (!response.ok) return { ok: false, reason: `GitHub responded with HTTP ${response.status}.` };
  const parsed = userSchema.safeParse(await response.json().catch(() => undefined));
  return parsed.success
    ? { ok: true, login: parsed.data.login }
    : { ok: false, reason: "Unexpected response from GitHub." };
}
