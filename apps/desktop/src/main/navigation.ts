import { originOf } from "./server-url";

/**
 * Where a link or redirect may take a window:
 * - `app`: DoStack itself, stays in the window;
 * - `auth`: Google's sign-in pages, which connecting Calendar or Gmail passes through and which must come
 *   back to DoStack with this window's session (ADR 0013), so they stay in the window too;
 * - `external`: any other web or mail link, opened in the person's browser;
 * - `block`: everything else (file:, custom schemes, javascript:), ignored.
 */
export type NavigationDecision = "app" | "auth" | "external" | "block";

const GOOGLE_SIGN_IN = /^accounts\.google\.(?:com|co\.[a-z]{2}|com\.[a-z]{2}|[a-z]{2})$/;

export function classifyNavigation(target: string, appOrigin: string): NavigationDecision {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return "block";
  }
  if (originOf(target) === appOrigin) return "app";
  if (url.protocol === "https:" && (GOOGLE_SIGN_IN.test(url.hostname) || url.hostname === "accounts.youtube.com")) {
    return "auth";
  }
  if (url.protocol === "https:" || url.protocol === "http:" || url.protocol === "mailto:") return "external";
  return "block";
}
