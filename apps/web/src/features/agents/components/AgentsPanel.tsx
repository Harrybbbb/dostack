"use client";

import { Box, Button, Skeleton, Text } from "@chakra-ui/react";
import { Plus } from "lucide-react";
import NextLink from "next/link";
import { MonogramTile } from "@/components/data-display/IconTile";
import { GroupedList, GroupedRow, Panel, RowChevron } from "@/components/layout/Panel";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { useAgents } from "../api/queries";

/** The workspace's most recently edited agents, for the overview. */
export function AgentsPanel() {
  const { current: workspace } = useCurrentWorkspace();
  const agents = useAgents(workspace?.id, { status: "ACTIVE", sort: "updated" });
  const items = (agents.data?.pages[0]?.items ?? []).slice(0, 5);

  return (
    <Panel
      title="Your agents"
      description="Open one to give it something to do."
      headerAside={
        <Button asChild size="xs" variant="ghost">
          <NextLink href="/agents">All agents</NextLink>
        </Button>
      }
    >
      {agents.isPending ? (
        <Box p="4">
          <Skeleton h="16" />
        </Box>
      ) : items.length === 0 ? (
        <Box p="4">
          <Text fontSize="sm" color="textMuted">
            No agents yet. Describe a job and DoStack works out how to do it.
          </Text>
          <Button asChild size="sm" variant="outline" mt="3">
            <NextLink href="/agents/new">
              <Plus aria-hidden /> New agent
            </NextLink>
          </Button>
        </Box>
      ) : (
        <GroupedList label="Your agents">
          {items.map((agent) => (
            <GroupedRow
              key={agent.id}
              interactive
              leading={<MonogramTile text={agent.name} size={8} />}
              trailing={<RowChevron />}
            >
              <Text
                asChild
                fontSize="sm"
                fontWeight="medium"
                lineClamp={1}
                _after={{ content: '""', position: "absolute", inset: "0" }}
              >
                <NextLink href={`/agents/${agent.id}`}>{agent.name}</NextLink>
              </Text>
              <Text fontSize="xs" color="textMuted" truncate>
                {agent.description || "No description."}
              </Text>
            </GroupedRow>
          ))}
        </GroupedList>
      )}
    </Panel>
  );
}
