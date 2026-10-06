"use client";

import { Box, Button, Skeleton, Text } from "@chakra-ui/react";
import NextLink from "next/link";
import { GroupedList, Panel } from "@/components/layout/Panel";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { useRuns } from "../api/queries";
import { RunRow } from "./RunRow";

/** The workspace's latest runs, for the overview. */
export function RecentRunsPanel() {
  const { current: workspace } = useCurrentWorkspace();
  const runs = useRuns(workspace?.id, "ALL");
  const items = (runs.data?.pages[0]?.items ?? []).slice(0, 6);
  return (
    <Panel
      title="Recent runs"
      description="What your agents have been doing."
      headerAside={
        <Button asChild size="xs" variant="ghost">
          <NextLink href="/runs">All runs</NextLink>
        </Button>
      }
    >
      {runs.isPending ? (
        <Box p="4">
          <Skeleton h="16" />
        </Box>
      ) : items.length === 0 ? (
        <Box p="4">
          <Text fontSize="sm" color="textMuted">
            No runs yet. Open an agent and choose Run.
          </Text>
          <Button asChild size="sm" variant="outline" mt="3">
            <NextLink href="/agents">Go to agents</NextLink>
          </Button>
        </Box>
      ) : (
        <GroupedList label="Recent runs">
          {items.map((run) => (
            <RunRow key={run.id} run={run} detail="agent" />
          ))}
        </GroupedList>
      )}
    </Panel>
  );
}
