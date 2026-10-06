"use client";

import { type Run } from "@agentos/contracts";
import { Flex, Text } from "@chakra-ui/react";
import NextLink from "next/link";
import { StatusBadge } from "@/components/feedback/StatusBadge";
import { GroupedRow, RowChevron } from "@/components/layout/Panel";
import { formatRelative } from "@/lib/formatting/time";
import { formatDuration, RUN_STATUS } from "../presentation";

/**
 * A run in a grouped list; the whole row opens the run inspector.
 * `detail`: "full" (runs page), "agent" (overview), "time" (an agent's own runs).
 */
export function RunRow({ run, detail = "full" }: { run: Run; detail?: "full" | "agent" | "time" }) {
  const status = RUN_STATUS[run.status];
  const meta =
    detail === "time"
      ? formatRelative(run.createdAt)
      : [
          run.agent.name,
          formatRelative(run.createdAt),
          detail === "full" && run.startedAt ? formatDuration(run.startedAt, run.finishedAt) : null,
          detail === "full" && run.pendingApprovals ? `${run.pendingApprovals} waiting for approval` : null,
        ]
          .filter(Boolean)
          .join(" · ");
  return (
    <GroupedRow
      interactive
      wrap
      trailing={
        <Flex align="center" gap="2" flexShrink={0}>
          <StatusBadge tone={status.tone} label={status.label} />
          <RowChevron />
        </Flex>
      }
    >
      <Text
        asChild
        fontSize="sm"
        fontWeight="medium"
        lineClamp={1}
        _focusVisible={{ outline: "none" }}
        _after={{ content: '""', position: "absolute", inset: "0" }}
        css={{ "&:focus-visible::after": { outline: "2px solid", outlineColor: "focusRing", outlineOffset: "-2px" } }}
      >
        <NextLink href={`/runs/${run.id}`}>{run.objective}</NextLink>
      </Text>
      <Text fontSize="xs" color="textMuted" truncate>
        {meta}
      </Text>
    </GroupedRow>
  );
}
