import { type ReactNode } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { CurrentWorkspaceProvider } from "@/features/workspaces/current-workspace";

export default function AuthenticatedLayout({ children }: { children: ReactNode }) {
  return (
    <CurrentWorkspaceProvider>
      <AppShell>{children}</AppShell>
    </CurrentWorkspaceProvider>
  );
}
