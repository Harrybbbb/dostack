import { type Session, shell, type WebContents } from "electron";
import { isLocalPage } from "../shared/local";
import { log } from "./log";
import { classifyNavigation } from "./navigation";
import { originOf } from "./server-url";

/**
 * Session-wide rules for web content (Electron's security checklist): only DoStack's own pages may use the
 * microphone, and only for audio; everything else a page could ask for is refused.
 */
export function hardenSession(target: Session, appOrigin: () => string): void {
  target.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const own = originOf(details.requestingUrl) === appOrigin();
    if (permission === "media") {
      const types = "mediaTypes" in details ? (details.mediaTypes ?? []) : [];
      return callback(own && types.length > 0 && types.every((type) => type === "audio"));
    }
    callback(own && permission === "clipboard-sanitized-write");
  });
  target.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => {
    const own = requestingOrigin === appOrigin();
    if (permission === "media") return own && (!("mediaType" in details) || details.mediaType === "audio");
    return own && permission === "clipboard-sanitized-write";
  });
  target.setDevicePermissionHandler(() => false);
  target.setDisplayMediaRequestHandler((_request, callback) => callback({}));
}

function openExternally(url: string): void {
  void shell.openExternal(url).catch(() => log("warn", "Couldn't open a link in the browser"));
}

/**
 * Per-page rules: no new windows (web links open in the browser), no webviews, and navigation only within
 * DoStack (plus Google's sign-in for the Calendar/Gmail setup in the main window). `allowAuth` is false for
 * the notch, which never leaves DoStack.
 */
export function hardenContents(contents: WebContents, appOrigin: () => string, allowAuth: boolean): void {
  contents.setWindowOpenHandler(({ url }) => {
    if (classifyNavigation(url, appOrigin()) !== "block") openExternally(url);
    return { action: "deny" };
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());

  const guard = (event: { preventDefault(): void }, url: string, isMainFrame: boolean) => {
    if (!isMainFrame) return; // frames are governed by the page's own CSP
    if (isLocalPage(url) && isLocalPage(contents.getURL())) return;
    const decision = classifyNavigation(url, appOrigin());
    if (decision === "app" || (decision === "auth" && allowAuth)) return;
    event.preventDefault();
    if (decision === "external" || decision === "auth") openExternally(url);
  };
  contents.on("will-navigate", (event) => guard(event, event.url, event.isMainFrame));
  contents.on("will-redirect", (event) => guard(event, event.url, event.isMainFrame));
}
