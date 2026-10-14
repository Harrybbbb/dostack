"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { themePreference } from "@/components/theme/color-mode";
import { desktopBridge } from "@/lib/desktop";

/**
 * Inside DoStack for Mac (apps/desktop): menu commands ("Go › Runs", "Settings…") navigate without a
 * reload, and the window's own chrome follows the person's light/dark choice. Renders nothing; does
 * nothing in a browser.
 */
export function DesktopIntegration() {
  const router = useRouter();

  useEffect(() => {
    const desktop = desktopBridge();
    if (!desktop) return;
    const stopNavigating = desktop.onNavigate((path) => router.push(path));
    desktop.setAppearance(themePreference.get());
    const stopAppearance = themePreference.subscribe(() => desktop.setAppearance(themePreference.get()));
    return () => {
      stopNavigating();
      stopAppearance();
    };
  }, [router]);

  return null;
}
