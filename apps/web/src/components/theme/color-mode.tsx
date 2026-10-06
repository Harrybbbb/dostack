"use client";

import { useEffect } from "react";
import { flushSync } from "react-dom";
import { createLocalPreference, useMediaQuery, usePreference } from "@/lib/preferences";
import { durations, easings } from "@/theme/motion";
import { THEME_STORAGE_KEY } from "./theme-script";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_PREFERENCES: readonly ThemePreference[] = ["system", "light", "dark"];

export const themePreference = createLocalPreference<ThemePreference>(THEME_STORAGE_KEY, THEME_PREFERENCES, "system");

const DARK_QUERY = "(prefers-color-scheme: dark)";

function systemTheme(): ResolvedTheme {
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

export function resolveTheme(preference: ThemePreference, system: ResolvedTheme): ResolvedTheme {
  return preference === "system" ? system : preference;
}

function applyTheme(theme: ResolvedTheme) {
  const classes = document.documentElement.classList;
  classes.toggle("dark", theme === "dark");
  classes.toggle("light", theme === "light");
}

/** Swap without animating every color token (for browsers without View Transitions). */
function applyInstantly(theme: ResolvedTheme) {
  const root = document.documentElement;
  root.classList.add("theme-switching");
  applyTheme(theme);
  // Force a style flush so the swap happens with transitions off, then restore them.
  void window.getComputedStyle(root).opacity;
  // A timer, not rAF: rAF doesn't run in background tabs, which can switch via another tab.
  window.setTimeout(() => root.classList.remove("theme-switching"), 0);
}

/**
 * Change the appearance. With an `origin` (the toggle's center), the new
 * theme expands as a circle from that point; reduced-motion users and
 * browsers without View Transitions get an instant swap.
 */
export function setThemePreference(next: ThemePreference, origin?: { x: number; y: number }) {
  const before = resolveTheme(themePreference.get(), systemTheme());
  const after = resolveTheme(next, systemTheme());
  const commit = () => {
    flushSync(() => themePreference.set(next));
    applyTheme(after);
  };

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (before === after || !origin || reduceMotion || typeof document.startViewTransition !== "function") {
    themePreference.set(next);
    if (before !== after) applyInstantly(after);
    return;
  }

  const transition = document.startViewTransition(commit);
  const radius = Math.hypot(
    Math.max(origin.x, window.innerWidth - origin.x),
    Math.max(origin.y, window.innerHeight - origin.y),
  );
  void transition.ready.then(() => {
    document.documentElement.animate(
      {
        clipPath: [`circle(0px at ${origin.x}px ${origin.y}px)`, `circle(${radius}px at ${origin.x}px ${origin.y}px)`],
      },
      {
        duration: durations.slow * 1000 * 1.6,
        easing: `cubic-bezier(${easings.emphasized.join(",")})`,
        pseudoElement: "::view-transition-new(root)",
      },
    );
  });
}

/** The stored preference and the theme actually showing. */
export function useColorMode(): { preference: ThemePreference; resolved: ResolvedTheme } {
  const preference = usePreference(themePreference);
  const systemDark = useMediaQuery(DARK_QUERY);
  return { preference, resolved: resolveTheme(preference, systemDark ? "dark" : "light") };
}

/**
 * Mount once: keeps <html> in step with the OS setting and with other tabs.
 * Reads live values rather than render state, because the first (hydration)
 * render always sees the server fallback and would briefly flip the theme.
 */
export function ColorModeSync() {
  useEffect(() => {
    const sync = () => {
      const theme = resolveTheme(themePreference.get(), systemTheme());
      if (!document.documentElement.classList.contains(theme)) applyInstantly(theme);
    };
    sync();
    const media = window.matchMedia(DARK_QUERY);
    media.addEventListener("change", sync);
    const unsubscribe = themePreference.subscribe(sync);
    return () => {
      media.removeEventListener("change", sync);
      unsubscribe();
    };
  }, []);
  return null;
}
