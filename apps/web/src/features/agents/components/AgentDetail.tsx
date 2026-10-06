"use client";

import { type Agent, type AgentVersion } from "@agentos/contracts";
import { Badge, Box, Button, Flex, Heading, Skeleton, Stack, Text } from "@chakra-ui/react";
import { ArchiveRestore, ArrowLeft, Pencil, Play } from "lucide-react";
import NextLink from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Avatar } from "@/components/data-display/Avatar";
import { MonogramTile } from "@/components/data-display/IconTile";
import { ErrorState } from "@/components/feedback/ErrorState";
import { StatusBadge } from "@/components/feedback/StatusBadge";
import { toaster } from "@/components/feedback/toaster";
import { GroupedList, GroupedRow, Panel } from "@/components/layout/Panel";
import { Reveal } from "@/components/motion/PageTransition";
import { useRuns } from "@/features/runs/api/queries";
import { NewRunDialog } from "@/features/runs/components/NewRunDialog";
import { RunRow } from "@/features/runs/components/RunRow";
import { NoWorkspaceState } from "@/features/workspaces/components/NoWorkspaceState";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { ApiRequestError } from "@/lib/api/client";
import { formatDate, formatRelative } from "@/lib/formatting/time";
import { useAgent, useAgentVersions, useRestoreAgent } from "../api/queries";
import { AgentActionsMenu } from "./AgentActionsMenu";

function Header({ agent }: { agent: Agent }) {
  const archived = agent.status === "ARCHIVED";
  const restore = useRestoreAgent(agent.workspaceId);
  // `?run=1` (from "Save and run") opens the run dialog straight away.
  const searchParams = useSearchParams();
  const [running, setRunning] = useState(() => !archived && searchParams.get("run") === "1");
  return (
    <Reveal>
      <Button asChild variant="ghost" size="sm" ml="-2" mb="3" color="textMuted">
        <NextLink href="/agents">
          <ArrowLeft aria-hidden /> Agents
        </NextLink>
      </Button>
      <Flex gap="4" align={{ base: "flex-start", md: "center" }} mb="8" wrap="wrap">
        <Box filter={archived ? "grayscale(1)" : undefined}>
          <MonogramTile text={agent.name} size={9} />
        </Box>
        <Box flex="1" minW="0">
          <Flex gap="2.5" align="center" wrap="wrap">
            <Heading as="h1" fontSize={{ base: "2xl", md: "3xl" }} fontWeight="bold" letterSpacing="display" minW="0">
              {agent.name}
            </Heading>
            {archived ? (
              <Badge size="sm" variant="subtle" colorPalette="gray">
                Archived
              </Badge>
            ) : null}
          </Flex>
          <Text color="textMuted" mt="1" fontSize="sm">
            Version {agent.version}
            {agent.createdBy ? ` · created by ${agent.createdBy.displayName}` : ""} · edited{" "}
            {formatRelative(agent.updatedAt)}
          </Text>
        </Box>
        <Flex gap="2" align="center">
          {archived && agent.canEdit ? (
            <Button
              variant="outline"
              loading={restore.isPending}
              onClick={() =>
                restore.mutateAsync(agent.id).then(
                  () => toaster.success({ title: "Agent restored" }),
                  (error: unknown) =>
                    toaster.error({
                      title: "Couldn't restore the agent",
                      description: error instanceof ApiRequestError ? error.message : undefined,
                    }),
                )
              }
            >
              <ArchiveRestore aria-hidden /> Restore
            </Button>
          ) : null}
          {agent.canEdit && !archived ? (
            <Button asChild variant="outline">
              <NextLink href={`/agents/${agent.id}/edit`}>
                <Pencil aria-hidden /> Edit
              </NextLink>
            </Button>
          ) : null}
          {!archived ? (
            <Button onClick={() => setRunning(true)}>
              <Play aria-hidden /> Run
            </Button>
          ) : null}
          <AgentActionsMenu agent={agent} />
        </Flex>
        <NewRunDialog agent={agent} open={running} onOpenChange={setRunning} />
      </Flex>
    </Reveal>
  );
}

function VersionRow({ version, current }: { version: AgentVersion; current: boolean }) {
  return (
    <GroupedRow
      wrap
      leading={<Avatar name={version.createdBy?.displayName ?? "Deleted user"} size={8} />}
      trailing={current ? <StatusBadge tone="info" label="Current" /> : null}
    >
      <Text fontSize="sm" fontWeight="semibold">
        Version {version.version}
        <Text as="span" fontWeight="normal" color="textMuted">
          {" "}
          · {version.createdBy?.displayName ?? "Deleted user"} ·{" "}
          <time dateTime={version.createdAt} title={formatDate(version.createdAt)}>
            {formatRelative(version.createdAt)}
          </time>
        </Text>
      </Text>
      <Text fontSize="xs" color="textMuted" lineClamp={2}>
        {version.description}
      </Text>
    </GroupedRow>
  );
}

function VersionHistory({ agent }: { agent: Agent }) {
  const versions = useAgentVersions(agent.workspaceId, agent.id);
  const items = versions.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Panel
      title="Version history"
      description="Every description change is a new version. Runs will record the version they used."
    >
      {versions.isPending ? (
        <Stack p="4" gap="3">
          <Skeleton h="10" />
          <Skeleton h="10" />
        </Stack>
      ) : versions.isError ? (
        <Box p="4">
          <ErrorState
            title="Couldn't load the history"
            message={versions.error.message}
            onRetry={() => void versions.refetch()}
          />
        </Box>
      ) : (
        <>
          <GroupedList label="Versions">
            {items.map((version) => (
              <VersionRow key={version.version} version={version} current={version.version === agent.version} />
            ))}
          </GroupedList>
          {versions.hasNextPage ? (
            <Flex justify="center" p="3" borderTopWidth="0.5px" borderColor="separator">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void versions.fetchNextPage()}
                loading={versions.isFetchingNextPage}
              >
                Show older versions
              </Button>
            </Flex>
          ) : null}
        </>
      )}
    </Panel>
  );
}

function RecentRuns({ agent }: { agent: Agent }) {
  const runs = useRuns(agent.workspaceId, "ALL", agent.id);
  const items = (runs.data?.pages[0]?.items ?? []).slice(0, 5);
  return (
    <Panel
      title="Recent runs"
      headerAside={
        items.length > 0 ? (
          <Button asChild size="xs" variant="ghost">
            <NextLink href="/runs">All runs</NextLink>
          </Button>
        ) : undefined
      }
    >
      {runs.isPending ? (
        <Box p="4">
          <Skeleton h="10" />
        </Box>
      ) : items.length === 0 ? (
        <Text fontSize="sm" color="textMuted" p="4">
          No runs yet. Choose Run to give this agent something to do.
        </Text>
      ) : (
        <GroupedList label="Recent runs">
          {items.map((run) => (
            <RunRow key={run.id} run={run} detail="time" />
          ))}
        </GroupedList>
      )}
    </Panel>
  );
}

export function AgentDetail({ agentId }: { agentId: string }) {
  const { current: workspace, isPending: workspacePending } = useCurrentWorkspace();
  const query = useAgent(workspace?.id, agentId);

  if (!workspacePending && !workspace) return <NoWorkspaceState />;
  if (query.isError) {
    const missing = query.error instanceof ApiRequestError && query.error.status === 404;
    return (
      <Stack gap="4" maxW="xl">
        <ErrorState
          title={missing ? "Agent not found" : "Couldn't load this agent"}
          message={
            missing
              ? `It may have been removed, or it belongs to a workspace other than ${workspace?.name ?? "this one"}.`
              : query.error.message
          }
          onRetry={missing ? undefined : () => void query.refetch()}
        />
        <Button asChild variant="outline" alignSelf="flex-start">
          <NextLink href="/agents">Back to agents</NextLink>
        </Button>
      </Stack>
    );
  }
  if (!query.data) {
    return (
      <Stack gap="6" aria-busy="true" aria-label="Loading agent">
        <Skeleton h="16" borderRadius="panel" />
        <Skeleton h="64" borderRadius="panel" />
      </Stack>
    );
  }

  const agent = query.data;
  return (
    <>
      <Header agent={agent} />
      <Stack gap="6" maxW="3xl">
        <RecentRuns agent={agent} />
        <Panel title="What it does">
          <Text px="4" py="4" fontSize="sm" whiteSpace="pre-wrap" lineHeight="1.6" overflowWrap="anywhere">
            {agent.description}
          </Text>
        </Panel>
        <VersionHistory agent={agent} />
      </Stack>
    </>
  );
}
