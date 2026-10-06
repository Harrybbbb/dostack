"use client";

import { Button, Skeleton, Stack } from "@chakra-ui/react";
import NextLink from "next/link";
import { ErrorState } from "@/components/feedback/ErrorState";
import { NoWorkspaceState } from "@/features/workspaces/components/NoWorkspaceState";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { ApiRequestError } from "@/lib/api/client";
import { useAgent } from "../../api/queries";
import { AgentEditor } from "./AgentEditor";

function Blocked({ title, message, href }: { title: string; message: string; href: string }) {
  return (
    <Stack gap="4" maxW="xl">
      <ErrorState title={title} message={message} />
      <Button asChild variant="outline" alignSelf="flex-start">
        <NextLink href={href}>Go back</NextLink>
      </Button>
    </Stack>
  );
}

function Loading() {
  return (
    <Stack gap="6" aria-busy="true" aria-label="Loading">
      <Skeleton h="16" borderRadius="panel" />
      <Skeleton h="96" borderRadius="panel" />
    </Stack>
  );
}

export function NewAgentPage() {
  const { current: workspace, isPending } = useCurrentWorkspace();
  if (isPending) return <Loading />;
  if (!workspace) return <NoWorkspaceState />;
  return <AgentEditor key={workspace.id} workspaceId={workspace.id} />;
}

export function EditAgentPage({ agentId }: { agentId: string }) {
  const { current: workspace, isPending } = useCurrentWorkspace();
  const query = useAgent(workspace?.id, agentId);

  if (!isPending && !workspace) return <NoWorkspaceState />;
  if (query.isError) {
    const missing = query.error instanceof ApiRequestError && query.error.status === 404;
    return (
      <Blocked
        title={missing ? "Agent not found" : "Couldn't load this agent"}
        message={missing ? "It may have been removed, or it belongs to another workspace." : query.error.message}
        href="/agents"
      />
    );
  }
  if (!workspace || !query.data) return <Loading />;

  const agent = query.data;
  if (!agent.canEdit) {
    return (
      <Blocked
        title="You can't edit this agent"
        message="Only the agent's creator and workspace admins or owners can change it. You can duplicate it and edit your copy."
        href={`/agents/${agent.id}`}
      />
    );
  }
  if (agent.status === "ARCHIVED") {
    return (
      <Blocked
        title="This agent is archived"
        message="Restore it from its page before editing."
        href={`/agents/${agent.id}`}
      />
    );
  }
  // Re-mount when the saved version changes so the draft starts from it.
  return <AgentEditor key={`${agent.id}:${agent.version}`} workspaceId={workspace.id} agent={agent} />;
}
