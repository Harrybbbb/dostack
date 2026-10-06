"use client";

import { type AuditEntry } from "@agentos/contracts";
import { Box, Button, Flex, Skeleton, Text } from "@chakra-ui/react";
import { Avatar } from "@/components/data-display/Avatar";
import { ErrorState } from "@/components/feedback/ErrorState";
import { GroupedList, GroupedRow, Panel } from "@/components/layout/Panel";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { formatRelative } from "@/lib/formatting/time";
import { useAuditLog } from "../api/queries";

const ACTION_LABELS: Record<string, string> = {
  "workspace.created": "created the workspace",
  "workspace.settings_changed": "changed agent permissions",
  "member.added": "added a member",
  "member.removed": "removed a member",
  "member.left": "left the workspace",
  "member.role_changed": "changed a member's role",
  "agent.created": "created an agent",
  "agent.updated": "edited an agent",
  "agent.archived": "archived an agent",
  "agent.restored": "restored an agent",
  "agent.duplicated": "duplicated an agent",
  "run.created": "started a run",
  "run.cancelled": "cancelled a run",
  "run.interrupted": "gave a run new instructions",
  "approval.approved": "approved an action",
  "approval.rejected": "rejected an action",
  "integration.connected": "connected an integration",
  "integration.disconnected": "disconnected an integration",
  "runner.registered": "registered a runner",
  "runner.revoked": "revoked a runner",
};

function describe(entry: AuditEntry): string {
  const m = entry.metadata;
  const detail =
    typeof m.name === "string"
      ? ` “${m.name}”`
      : typeof m.email === "string"
        ? ` (${m.email})`
        : typeof m.summary === "string"
          ? `: ${m.summary}`
          : typeof m.account === "string"
            ? ` (GitHub as ${m.account})`
            : "";
  return `${ACTION_LABELS[entry.action] ?? entry.action}${detail}`;
}

export function ActivityLogPanel() {
  const { current: workspace } = useCurrentWorkspace();
  const canView = workspace?.role === "OWNER" || workspace?.role === "ADMIN";
  const log = useAuditLog(workspace?.id, canView);
  if (!canView) return null;
  const items = log.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Panel title="Activity log" description="Who did what in this workspace. Visible to owners and admins.">
      {log.isPending ? (
        <Box p="4">
          <Skeleton h="16" />
        </Box>
      ) : log.isError ? (
        <Box p="4">
          <ErrorState title="Couldn't load the activity log" message={log.error.message} />
        </Box>
      ) : items.length === 0 ? (
        <Text p="4" fontSize="sm" color="textMuted">
          Nothing yet.
        </Text>
      ) : (
        <>
          <GroupedList label="Activity log">
            {items.map((entry) => (
              <GroupedRow key={entry.id} wrap leading={<Avatar name={entry.actor?.displayName ?? "?"} size={8} />}>
                <Text fontSize="sm">
                  <Text as="span" fontWeight="semibold">
                    {entry.actor?.displayName ?? "Someone"}
                  </Text>{" "}
                  {describe(entry)}
                </Text>
                <Text fontSize="xs" color="textMuted">
                  {formatRelative(entry.createdAt)}
                </Text>
              </GroupedRow>
            ))}
          </GroupedList>
          {log.hasNextPage ? (
            <Flex justify="center" p="3" borderTopWidth="0.5px" borderColor="separator">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void log.fetchNextPage()}
                loading={log.isFetchingNextPage}
              >
                Show older
              </Button>
            </Flex>
          ) : null}
        </>
      )}
    </Panel>
  );
}
