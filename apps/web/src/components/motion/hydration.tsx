"use client";

import { useEffect } from "react";

let hydrated = false;

/**
 * True once the app has hydrated. Server-rendered UI must be visible before
 * JavaScript runs, so entrance animations only apply to elements that mount
 * after hydration (navigations, data that arrives later). Reading a module
 * flag keeps server and first client render identical.
 */
export function isHydrated(): boolean {
  return hydrated;
}

/** Mount once at the root; parent effects run after every child's, i.e. after hydration. */
export function HydrationMarker() {
  useEffect(() => {
    hydrated = true;
  }, []);
  return null;
}

/** `initial` prop for entrance animations that must not hide server-rendered content. */
export function entranceInitial<T extends string>(variant: T): T | false {
  return hydrated ? variant : false;
}
