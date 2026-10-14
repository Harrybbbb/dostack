import { type DostackDesktopBridge } from "@agentos/contracts";

/**
 * DoStack for Mac (apps/desktop) exposes `window.dostackDesktop` to DoStack's own pages; in a browser it's
 * absent. Everything desktop-only goes through this, so the web app works the same without it.
 */
export function desktopBridge(): DostackDesktopBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as { dostackDesktop?: unknown }).dostackDesktop;
  return bridge && typeof bridge === "object" ? (bridge as DostackDesktopBridge) : null;
}
