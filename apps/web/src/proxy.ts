import { type NextRequest, NextResponse } from "next/server";

// Better Auth session cookie (cookiePrefix "agentos"); __Secure- variant on HTTPS.
const SESSION_COOKIES = ["agentos.session_token", "__Secure-agentos.session_token"];
const AUTH_PAGES = ["/sign-in", "/sign-up"];
/**
 * Reachable with or without a session (password reset links, the development mailbox, and the Mac app's
 * voice notch, which asks people to sign in itself rather than turning into a sign-in page).
 */
const OPEN_PAGES = ["/forgot-password", "/reset-password", "/dev/mailbox", "/notch"];

/**
 * Optimistic routing only: checks that a session cookie exists. The API
 * validates the session on every request; a stale cookie surfaces as a 401
 * there and the app sends the user back to sign in.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const hasSession = SESSION_COOKIES.some((name) => request.cookies.has(name));
  const isAuthPage = AUTH_PAGES.includes(pathname);
  if (OPEN_PAGES.includes(pathname)) return NextResponse.next();

  if (!hasSession && !isAuthPage) {
    const url = new URL("/sign-in", request.url);
    if (pathname !== "/") url.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(url);
  }
  if (hasSession && isAuthPage) {
    return NextResponse.redirect(new URL("/", request.url));
  }
  return NextResponse.next();
}

export const config = {
  // Everything except the API proxy, Next internals, and static files.
  matcher: ["/((?!v1/|_next/|favicon.ico|.*\\.(?:svg|png|jpg|ico|webp|txt|wasm|onnx)$).*)"],
};
