/**
 * The user agent DoStack's windows send: Chrome's, without the Electron and app-name tokens (some sign-in
 * pages, Google's among them, turn away embedded browsers by those), plus `DoStackDesktop/<version>` so the
 * web app can make room for the window controls before its first paint.
 */
export function desktopUserAgent(base: string, appName: string, version: string): string {
  const escaped = appName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const cleaned = base
    .replace(/ Electron\/\S+/g, "")
    .replace(new RegExp(` ${escaped}/\\S+`, "g"), "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return `${cleaned} DoStackDesktop/${version}`;
}
