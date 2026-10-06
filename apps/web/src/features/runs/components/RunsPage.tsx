"use client";

import { Box, Button, Flex, Skeleton, Stack } from "@chakra-ui/react";
import { Play } from "lucide-react";
import NextLink from "next/link";
import { useState } from "react";
import { EmptyState } from "@/components/feedback/EmptyState";
import { ErrorState } from "@/components/feedback/ErrorState";
import { GroupedList, Panel } from "@/components/layout/Panel";
import { PageHeader } from "@/components/layout/PageHeader";
import { Reveal } from "@/components/motion/PageTransition";
import { SegmentedControl } from "@/features/agents/components/SegmentedControl";
import { NoWorkspaceState } from "@/features/workspaces/components/NoWorkspaceState";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { useRuns } from "../api/queries";
import { RunRow } from "./RunRow";

type Filter = "ALL" | "ACTIVE" | "WAITING_FOR_APPROVAL";

export function RunsPage() {
  const { current: workspace, isPending: workspacePending } = useCurrentWorkspace();
  const [filter, setFilter] = useState<Filter>("ALL");
  const runs = useRuns(workspace?.id, filter);

  if (!workspacePending && !workspace) return <NoWorkspaceState />;
  const items = runs.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      <PageHeader
        eyebrow={workspace?.name}
        title="Runs"
        description="Every time an agent works on something. Open a run to follow it live or approve its actions."
        actions={
          <Button asChild variant="outline">
            <NextLink href="/agents">Start from an agent</NextLink>
          </Button>
        }
      />
      <Stack gap="5">
        <Reveal>
          <SegmentedControl
            label="Filter runs"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "ALL", label: "All" },
              { value: "ACTIVE", label: "Active" },
              { value: "WAITING_FOR_APPROVAL", label: "Needs approval" },
            ]}
          />
        </Reveal>
        <Panel title={filter === "ALL" ? "All runs" : filter === "ACTIVE" ? "Active runs" : "Waiting for approval"}>
          {runs.isPending ? (
            <Stack p="4" gap="3" aria-busy="true">
              <Skeleton h="10" />
              <Skeleton h="10" />
            </Stack>
          ) : runs.isError && items.length === 0 ? (
            <Box p="4">
              <ErrorState title="Couldn't load runs" message={runs.error.message} onRetry={() => void runs.refetch()} />
            </Box>
          ) : items.length === 0 ? (
            <EmptyState
              inset
              icon={Play}
              title={filter === "ALL" ? "No runs yet" : "Nothing here right now"}
              description={
                filter === "ALL"
                  ? "Open an agent and choose Run to give it something to do."
                  : "Runs appear here while they match this filter."
              }
            />
          ) : (
            <GroupedList label="Runs">
              {items.map((run) => (
                <RunRow key={run.id} run={run} />
              ))}
            </GroupedList>
          )}
          {runs.hasNextPage ? (
            <Flex justify="center" p="3" borderTopWidth="0.5px" borderColor="separator">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void runs.fetchNextPage()}
                loading={runs.isFetchingNextPage}
              >
                Load more
              </Button>
            </Flex>
          ) : null}
        </Panel>
      </Stack>
    </>
  );
}
