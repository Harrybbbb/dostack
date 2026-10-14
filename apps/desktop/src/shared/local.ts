/**
 * The app's own pages (the connect screen) are served from `dostack-app://local/…` out of `static/`, not
 * from file:// (Electron's security guidance), and talk to the main process over these channels only.
 */
export const LOCAL_SCHEME = "dostack-app";
export const LOCAL_ORIGIN = `${LOCAL_SCHEME}://local`;

export const CONNECT_CHANNELS = {
  /** invoke → `ConnectState` */
  state: "dostack:connect-state",
  /** invoke(address) → `{ ok: true } | { ok: false; reason }` */
  save: "dostack:connect-save",
  /** send: try the current address again */
  retry: "dostack:connect-retry",
} as const;

export interface ConnectState {
  serverUrl: string;
  /** Why the screen is showing: the server didn't answer, or the person chose "Change Server…". */
  reason: "unreachable" | "change";
  version: string;
}

/** Passed to app windows' preload as `--dostack-origin=<origin>`: the bridge exists only on that origin. */
export const ORIGIN_ARGUMENT = "--dostack-origin=";

/** Passed to app windows' preload as `--dostack-version=<version>`. */
export const VERSION_ARGUMENT = "--dostack-version=";

/** The arguments every DoStack window's preload reads. */
export function windowArguments(origin: string, version: string): string[] {
  return [`${ORIGIN_ARGUMENT}${origin}`, `${VERSION_ARGUMENT}${version}`];
}

/**
 * Whether `url` is one of the app's own pages. Compared as text: to Node, a custom scheme has an opaque
 * ("null") origin, so `new URL(url).origin` can't tell.
 */
export function isLocalPage(url: string | undefined | null): boolean {
  return typeof url === "string" && url.startsWith(`${LOCAL_ORIGIN}/`) && !url.includes("..");
}
