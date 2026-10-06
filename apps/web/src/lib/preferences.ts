"use client";

import { useSyncExternalStore } from "react";

/**
 * A per-browser UI preference kept in localStorage (appearance, pointer).
 * Never put anything sensitive here: it is readable by any script on the
 * origin. Reads are validated against the allowed values, so a tampered or
 * stale entry falls back to the default.
 */
export interface LocalPreference<T extends string> {
  get: () => T;
  set: (value: T) => void;
  subscribe: (listener: () => void) => () => void;
  readonly key: string;
  readonly fallback: T;
}

export function createLocalPreference<T extends string>(
  key: string,
  values: readonly T[],
  fallback: T,
): LocalPreference<T> {
  const listeners = new Set<() => void>();

  const get = (): T => {
    try {
      const stored = window.localStorage.getItem(key);
      return values.includes(stored as T) ? (stored as T) : fallback;
    } catch {
      return fallback;
    }
  };

  const set = (value: T) => {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Storage can be unavailable (private mode, blocked site data); the choice lasts for this page only.
    }
    listeners.forEach((listener) => listener());
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    // Keep other tabs in step.
    const onStorage = (event: StorageEvent) => {
      if (event.key === key) listener();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", onStorage);
    };
  };

  return { get, set, subscribe, key, fallback };
}

/** Current value; the server render (and hydration) always sees the fallback. */
export function usePreference<T extends string>(preference: LocalPreference<T>): T {
  return useSyncExternalStore(preference.subscribe, preference.get, () => preference.fallback);
}

/** Subscribe to a media query, e.g. `(prefers-color-scheme: dark)`. False on the server. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", listener);
      return () => list.removeEventListener("change", listener);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
