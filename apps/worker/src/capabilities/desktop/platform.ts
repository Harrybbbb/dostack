/** The desktops DoStack can operate (ADR 0015). */
export type DesktopPlatform = "mac" | "windows";

/**
 * A Node `process.platform` ("darwin", "win32") or a runner's reported platform ("darwin", "windows")
 * as a desktop platform; null where desktop control isn't supported (Linux).
 */
export function desktopPlatform(value: string | null | undefined): DesktopPlatform | null {
  const name = (value ?? "").toLowerCase();
  if (name === "darwin" || name === "mac" || name === "macos") return "mac";
  if (name === "win32" || name === "windows") return "windows";
  return null;
}

/** The desktop this process can operate itself, if any. */
export const LOCAL_DESKTOP = desktopPlatform(process.platform);
