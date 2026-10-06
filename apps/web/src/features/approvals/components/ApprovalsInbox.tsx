"use client";

import { Skeleton, Stack } from "@chakra-ui/react";
import { CheckCheck } from "lucide-react";
import { useState } from "react";
import { EmptyState } from "@/components/feedback/EmptyState";
import { ErrorState } from "@/components/feedback/ErrorState";
import { PageHeader } from "@/components/layout/PageHeader";
import { Reveal } from "@/components/motion/PageTransition";
import { SegmentedControl } from "@/features/agents/components/SegmentedControl";
import { useApprovals } from "@/features/runs/api/queries";
import { NoWorkspaceState } from "@/features/workspaces/components/NoWorkspaceState";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { ApprovalCard } from "./ApprovalCard";

type Filter = "PENDING" | "ALL";

export function ApprovalsInbox() {
  const { current: workspace, isPending: workspacePending } = useCurrentWorkspace();
  const [filter, setFilter] = useState<Filter>("PENDING");
  const approvals = useApprovals(workspace?.id, filter);

  if (!workspacePending && !workspace) return <NoWorkspaceState />;

  return (
    <>
      <PageHeader
        eyebrow={workspace?.name}
        title="Approvals"
        description="Agents ask here before anything risky or that leaves your computer: scripts, GitHub comments and reviews, code changes, sending email, answers on forms and submitting them. Opening apps and adding notes or reminders happen right away."
      />
      <Stack gap="5" maxW="3xl">
        <Reveal>
          <SegmentedControl
            label="Filter approvals"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "PENDING", label: "Waiting" },
              { value: "ALL", label: "History" },
            ]}
          />
        </Reveal>
        {approvals.isPending ? (
          <Skeleton h="32" borderRadius="panel" />
        ) : approvals.isError ? (
          <ErrorState
            title="Couldn't load approvals"
            message={approvals.error.message}
            onRetry={() => void approvals.refetch()}
          />
        ) : approvals.data.items.length === 0 ? (
          <EmptyState
            icon={CheckCheck}
            title={filter === "PENDING" ? "You're all caught up" : "No approvals yet"}
            description="When an agent wants to change something, it waits here for a decision."
          />
        ) : (
          approvals.data.items.map((approval) => <ApprovalCard key={approval.id} approval={approval} showRun />)
        )}
      </Stack>
    </>
  );
}
