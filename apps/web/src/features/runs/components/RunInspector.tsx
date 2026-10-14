"use client";

import { isTerminalRunStatus, type RunEvent } from "@agentos/contracts";
import { Box, Button, Flex, Grid, Heading, Skeleton, Stack, Text } from "@chakra-ui/react";
import { ArrowLeft, CircleAlert, CircleCheck, Square } from "lucide-react";
import NextLink from "next/link";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ErrorState } from "@/components/feedback/ErrorState";
import { StatusBadge } from "@/components/feedback/StatusBadge";
import { toaster } from "@/components/feedback/toaster";
import { GroupedList, GroupedRow, Panel } from "@/components/layout/Panel";
import { Reveal } from "@/components/motion/PageTransition";
import { useMe } from "@/features/account/api/queries";
import { ApprovalCard } from "@/features/approvals/components/ApprovalCard";
import { NoWorkspaceState } from "@/features/workspaces/components/NoWorkspaceState";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { ApiRequestError } from "@/lib/api/client";
import { formatRelative } from "@/lib/formatting/time";
import { runKeys, useCancelRun, useRun, useRunApprovals, useRunEvents, useRunTasks } from "../api/queries";
import { formatDuration, RUN_STATUS, TASK_STATUS } from "../presentation";
import { RunActivity } from "./RunActivity";
import { RunComposer } from "./RunComposer";

const REFRESH_ON = new Set([
  "run.status",
  "task.status",
  "plan.created",
  "approval.requested",
  "approval.resolved",
  "run.summary",
  "run.error",
  "user.message",
  "run.agent", // the run was handed to another agent: its header changes
]);

export function RunInspector({ runId }: { runId: string }) {
  const { current: workspace, isPending: workspacePending } = useCurrentWorkspace();
  const me = useMe();
  const queryClient = useQueryClient();
  const workspaceId = workspace?.id;
  const run = useRun(workspaceId, runId);
  const tasks = useRunTasks(workspaceId, runId);
  const approvals = useRunApprovals(workspaceId, runId);
  const cancel = useCancelRun(workspaceId ?? "", runId);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const running = run.data ? !isTerminalRunStatus(run.data.status) : true;
  const { events, state } = useRunEvents(
    workspaceId,
    runId,
    (event: RunEvent) => {
      if (workspaceId && REFRESH_ON.has(event.type)) {
        void queryClient.invalidateQueries({ queryKey: runKeys.detail(workspaceId, runId) });
      }
    },
    running,
  );

  if (!workspacePending && !workspace) return <NoWorkspaceState />;
  if (run.isError) {
    const missing = run.error instanceof ApiRequestError && run.error.status === 404;
    return (
      <Stack gap="4" maxW="xl">
        <ErrorState
          title={missing ? "Run not found" : "Couldn't load this run"}
          message={missing ? "It may belong to another workspace." : run.error.message}
          onRetry={missing ? undefined : () => void run.refetch()}
        />
        <Button asChild variant="outline" alignSelf="flex-start">
          <NextLink href="/runs">Back to runs</NextLink>
        </Button>
      </Stack>
    );
  }
  if (!run.data || !workspace) {
    return (
      <Stack gap="6" aria-busy="true" aria-label="Loading run">
        <Skeleton h="20" borderRadius="panel" />
        <Skeleton h="64" borderRadius="panel" />
      </Stack>
    );
  }

  const data = run.data;
  const status = RUN_STATUS[data.status];
  const finished = isTerminalRunStatus(data.status);
  const canManage = workspace.role !== "MEMBER" || (data.createdBy !== null && data.createdBy.id === me.data?.id);
  const pending = approvals.data?.items.filter((a) => a.status === "PENDING") ?? [];
  const decided = approvals.data?.items.filter((a) => a.status !== "PENDING") ?? [];
  const steps = tasks.data?.items.length ?? 0;
  const sidebar = steps > 1 || decided.length > 0;

  async function onCancel() {
    try {
      await cancel.mutateAsync();
      toaster.success({ title: "Stopping the run" });
      setConfirmCancel(false);
    } catch (error) {
      toaster.error({
        title: "Couldn't cancel",
        description: error instanceof ApiRequestError ? error.message : undefined,
      });
    }
  }

  return (
    <>
      <Reveal>
        <Button asChild variant="ghost" size="sm" ml="-2" mb="3" color="textMuted">
          <NextLink href="/runs">
            <ArrowLeft aria-hidden /> Runs
          </NextLink>
        </Button>
        <Flex gap="4" align="flex-start" justify="space-between" wrap="wrap" mb="6">
          <Box minW="0" flex="1">
            <Flex gap="2" align="center" mb="2" wrap="wrap">
              <StatusBadge tone={status.tone} label={status.label} />
              {!finished ? (
                <Text fontSize="xs" color="textSubtle">
                  {state === "live" ? "Live" : state === "reconnecting" ? "Reconnecting…" : "Connecting…"}
                </Text>
              ) : null}
            </Flex>
            <Heading as="h1" fontSize={{ base: "xl", md: "2xl" }} fontWeight="bold" letterSpacing="title" lineClamp={3}>
              {data.objective}
            </Heading>
            <Text fontSize="sm" color="textMuted" mt="1">
              <Text asChild color="accent" fontWeight="medium">
                <NextLink href={`/agents/${data.agent.id}`}>{data.agent.name}</NextLink>
              </Text>{" "}
              v{data.agent.version}
              {data.createdBy ? ` · started by ${data.createdBy.displayName}` : ""} · {formatRelative(data.createdAt)}
              {data.startedAt ? ` · ${formatDuration(data.startedAt, data.finishedAt)}` : ""}
            </Text>
          </Box>
          {!finished && canManage ? (
            <Button
              variant="outline"
              onClick={() => setConfirmCancel(true)}
              disabled={data.status === "CANCEL_REQUESTED"}
            >
              <Square aria-hidden /> {data.status === "CANCEL_REQUESTED" ? "Cancelling…" : "Cancel run"}
            </Button>
          ) : null}
        </Flex>
      </Reveal>

      <Stack gap="6">
        {!finished && canManage && data.status !== "CANCEL_REQUESTED" ? (
          <Reveal>
            <RunComposer workspaceId={workspace.id} runId={data.id} agent={data.agent} />
          </Reveal>
        ) : null}
        {pending.length > 0 ? (
          <Reveal>
            <Stack gap="3" as="section" aria-label="Needs your approval">
              <Heading as="h2" fontSize="md" fontWeight="semibold" letterSpacing="title">
                Needs {canManage ? "your " : ""}approval
              </Heading>
              {!canManage ? (
                <Text fontSize="sm" color="textMuted">
                  Only the person who started this run, or a workspace admin, can decide.
                </Text>
              ) : null}
              {pending.map((approval) => (
                <ApprovalCard key={approval.id} approval={approval} />
              ))}
            </Stack>
          </Reveal>
        ) : null}

        {data.summary || data.errorSummary ? (
          <Reveal>
            <Flex
              gap="3"
              p="4"
              borderRadius="panel"
              bg={data.status === "SUCCEEDED" ? "status.success.bg" : finished ? "status.error.bg" : "fillSubtle"}
              align="flex-start"
            >
              <Box
                asChild
                boxSize="5"
                mt="0.5"
                flexShrink={0}
                color={data.status === "SUCCEEDED" ? "status.success.solid" : "status.error.solid"}
              >
                {data.status === "SUCCEEDED" ? <CircleCheck aria-hidden /> : <CircleAlert aria-hidden />}
              </Box>
              <Box minW="0">
                <Text fontWeight="semibold" fontSize="sm">
                  {data.status === "SUCCEEDED" ? "Result" : status.label}
                </Text>
                {data.summary ? (
                  <Text fontSize="sm" whiteSpace="pre-wrap" overflowWrap="anywhere" mt="1">
                    {data.summary}
                  </Text>
                ) : null}
                {data.errorSummary && data.errorSummary !== data.summary ? (
                  <Text fontSize="sm" color="status.error.fg" mt="1" overflowWrap="anywhere">
                    {data.errorSummary}
                  </Text>
                ) : null}
              </Box>
            </Flex>
          </Reveal>
        ) : null}

        <Grid
          templateColumns={{
            base: "minmax(0, 1fr)",
            lg: sidebar ? "minmax(0, 3fr) minmax(0, 2fr)" : "minmax(0, 1fr)",
          }}
          gap="6"
          alignItems="start"
        >
          <Panel title="Activity" description="Everything the agent did, in order.">
            <RunActivity events={events} />
          </Panel>
          {sidebar ? (
            <Stack gap="6" minW="0">
              {/* Steps only when there are several: a one-step run (a question, one action) is just its activity. */}
              {steps > 1 ? (
                <Panel title="Steps">
                  {tasks.isPending ? (
                    <Box p="4">
                      <Skeleton h="10" />
                    </Box>
                  ) : (
                    <GroupedList label="Steps">
                      {tasks.data!.items.map((task, index) => (
                        <GroupedRow
                          key={task.id}
                          wrap
                          trailing={
                            <StatusBadge tone={TASK_STATUS[task.status].tone} label={TASK_STATUS[task.status].label} />
                          }
                        >
                          <Text fontSize="sm" fontWeight="medium" lineClamp={2}>
                            {/* Step numbers, never the planner's internal keys. */}
                            {tasks.data!.items.length > 1 ? `${index + 1}. ` : ""}
                            {task.title}
                          </Text>
                          <Text fontSize="xs" color="textMuted">
                            {[
                              task.startedAt ? formatDuration(task.startedAt, task.finishedAt) : null,
                              task.dependsOn.length
                                ? `after ${task.dependsOn.length > 1 ? "steps" : "step"} ${task.dependsOn
                                    .map((id) => {
                                      const position = tasks.data!.items.findIndex((t) => t.id === id);
                                      return position >= 0 ? String(position + 1) : "?";
                                    })
                                    .join(", ")}`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </Text>
                        </GroupedRow>
                      ))}
                    </GroupedList>
                  )}
                </Panel>
              ) : null}
              {decided.length > 0 ? (
                <Stack gap="3" as="section" aria-label="Decided approvals">
                  <Heading as="h2" fontSize="md" fontWeight="semibold" letterSpacing="title" px="1">
                    Approvals
                  </Heading>
                  {decided.map((approval) => (
                    <ApprovalCard key={approval.id} approval={approval} />
                  ))}
                </Stack>
              ) : null}
            </Stack>
          ) : null}
        </Grid>
      </Stack>

      <ConfirmDialog
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title="Cancel this run?"
        description="The agent stops at its next step. Anything it already did stays done."
        confirmLabel="Cancel run"
        destructive
        pending={cancel.isPending}
        onConfirm={() => void onCancel()}
      />
    </>
  );
}
