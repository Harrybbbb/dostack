"use client";

import { Stack } from "@chakra-ui/react";
import { ActivityLogPanel } from "@/features/platform/components/WorkspaceExtras";
import { AgentPermissionsPanel } from "@/features/workspaces/components/AgentPermissionsPanel";
import { MembersPanel } from "@/features/workspaces/components/MembersPanel";
import { NoWorkspaceState } from "@/features/workspaces/components/NoWorkspaceState";
import { WorkspaceDetailsPanel } from "@/features/workspaces/components/WorkspaceDetailsPanel";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";

export function WorkspaceSettings() {
  const { current, isPending } = useCurrentWorkspace();
  if (!isPending && !current) return <NoWorkspaceState />;
  return (
    <Stack gap="6" maxW="3xl">
      <WorkspaceDetailsPanel />
      <MembersPanel />
      <AgentPermissionsPanel />
      <ActivityLogPanel />
    </Stack>
  );
}
