"use client";

import { type Workspace } from "@agentos/contracts";
import { createContext, type ReactNode, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { useWorkspaces } from "./api/queries";

const STORAGE_KEY = "agentos.currentWorkspaceId";
const listeners = new Set<() => void>();

/** The workspace this browser last chose (shared by the Mac app's windows), if any. */
export function readStoredWorkspaceId(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

interface CurrentWorkspaceValue {
  workspaces: Workspace[];
  /** The selected workspace, falling back to the first one; undefined while loading or when the user has none. */
  current: Workspace | undefined;
  select: (workspaceId: string) => void;
  isPending: boolean;
  error: Error | null;
  refetch: () => void;
}

const CurrentWorkspaceContext = createContext<CurrentWorkspaceValue | null>(null);

/**
 * Tracks which workspace the UI is scoped to. The choice is a per-browser
 * convenience (localStorage); authorization is always enforced by the API.
 */
export function CurrentWorkspaceProvider({ children }: { children: ReactNode }) {
  const query = useWorkspaces();
  const storedId = useSyncExternalStore(subscribe, readStoredWorkspaceId, () => null);
  const workspaces = useMemo(() => query.data?.items ?? [], [query.data]);
  const current = workspaces.find((w) => w.id === storedId) ?? workspaces[0];

  const select = useCallback((workspaceId: string) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, workspaceId);
    } catch {
      // Storage may be unavailable (private mode); selection then lasts for this render only.
    }
    listeners.forEach((listener) => listener());
  }, []);

  const value = useMemo<CurrentWorkspaceValue>(
    () => ({
      workspaces,
      current,
      select,
      isPending: query.isPending,
      error: query.error,
      refetch: () => void query.refetch(),
    }),
    [workspaces, current, select, query],
  );
  return <CurrentWorkspaceContext.Provider value={value}>{children}</CurrentWorkspaceContext.Provider>;
}

export function useCurrentWorkspace(): CurrentWorkspaceValue {
  const value = useContext(CurrentWorkspaceContext);
  if (!value) throw new Error("useCurrentWorkspace must be used inside CurrentWorkspaceProvider");
  return value;
}
