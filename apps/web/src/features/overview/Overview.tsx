"use client";

import { Grid, Stack } from "@chakra-ui/react";
import { Greeting } from "@/features/account/components/Greeting";
import { AgentsPanel } from "@/features/agents/components/AgentsPanel";
import { RecentRunsPanel } from "@/features/runs/components/RecentRunsPanel";
import { NoWorkspaceState } from "@/features/workspaces/components/NoWorkspaceState";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { QuickActions } from "./QuickActions";

export function Overview() {
  const { current, isPending } = useCurrentWorkspace();
  return (
    <>
      <Greeting />
      {current ? <QuickActions /> : null}
      <Stack gap="6">
        {!isPending && !current ? <NoWorkspaceState /> : null}
        <Grid
          templateColumns={{ base: "minmax(0, 1fr)", xl: "minmax(0, 3fr) minmax(0, 2fr)" }}
          gap="6"
          alignItems="start"
        >
          <RecentRunsPanel />
          <AgentsPanel />
        </Grid>
      </Stack>
    </>
  );
}
