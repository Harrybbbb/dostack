/**
 * Which DoStack this app opens. People type an address ("dostack.example.com", "localhost:3000"); the app
 * keeps only its origin, since DoStack is served from the root.
 */

export type ServerUrlResult = { ok: true; origin: string } | { ok: false; reason: string };

/** Hosts on this Mac, where plain http is fine (a local `pnpm dev`). */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function normalizeServerUrl(input: string): ServerUrlResult {
  let text = input.trim();
  if (!text) return { ok: false, reason: "Enter the address of your DoStack." };
  if (text.length > 2_048) return { ok: false, reason: "That address is too long." };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const host = text.split(/[/:?#]/, 1)[0] ?? "";
    text = `${isLoopbackHost(host) ? "http" : "https"}://${text}`;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: "That isn't a web address." };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, reason: "Use an http or https address." };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "Leave the user name and password out of the address." };
  }
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
    return { ok: false, reason: "Use https for a DoStack that isn't on this Mac." };
  }
  return { ok: true, origin: url.origin };
}

/** The origin of `url`, or null when it isn't an absolute URL. */
export function originOf(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.origin === "null" ? null : parsed.origin;
  } catch {
    return null;
  }
}
