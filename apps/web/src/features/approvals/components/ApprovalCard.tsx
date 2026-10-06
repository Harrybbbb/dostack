"use client";

import { type Approval } from "@agentos/contracts";
import { Box, Button, Flex, Stack, Text, Textarea } from "@chakra-ui/react";
import { Check, Hand, PencilLine, X } from "lucide-react";
import NextLink from "next/link";
import { useState } from "react";
import { StatusBadge } from "@/components/feedback/StatusBadge";
import { ResumeUploadButton } from "@/features/account/components/ResumeUploadButton";
import { toaster } from "@/components/feedback/toaster";
import { useResolveApproval } from "@/features/runs/api/queries";
import { ApiRequestError } from "@/lib/api/client";
import { formatRelative } from "@/lib/formatting/time";

const RESOLVED = {
  APPROVED: { tone: "success", label: "Approved" },
  REJECTED: { tone: "error", label: "Rejected" },
  CANCELLED: { tone: "pending", label: "Cancelled" },
  PENDING: { tone: "warning", label: "Waiting for you" },
} as const;

// Details arrive with friendly labels from the API. Short identifying fields first, long text last.
const LEADING = [
  "To",
  "Cc",
  "Subject",
  "Title",
  "When",
  "Guests",
  "Where",
  "App",
  "Link",
  "Search",
  "Repository",
  "Pull request",
  "Decision",
  "Folder",
  "Due",
  "Browser",
  "Page",
  "Applied before",
  "Please check",
  "Button",
];
const TRAILING = [
  "Text",
  "Comment",
  "Notes",
  "Instructions",
  "Line comments",
  "Changed per your note",
  "Answers",
  "Resume",
];

/** What the agent wants to do, in plain language, with Approve / Reject. */
export function ApprovalCard({ approval, showRun = false }: { approval: Approval; showRun?: boolean }) {
  const resolve = useResolveApproval(approval.workspaceId);
  const [note, setNote] = useState("");
  const pending = approval.status === "PENDING";

  async function decide(decision: "approve" | "reject") {
    try {
      await resolve.mutateAsync({ approvalId: approval.id, decision, note: note.trim() || undefined });
      const asked = decision === "reject" && note.trim();
      toaster.success({
        title: decision === "approve" ? "Approved" : asked ? "Sent your changes" : "Rejected",
        description: asked
          ? "The agent will redo it and ask you again."
          : decision === "approve" && note.trim()
            ? "The agent will follow your note."
            : approval.summary,
      });
    } catch (error) {
      toaster.error({
        title: "Couldn't record the decision",
        description: error instanceof ApiRequestError ? error.message : undefined,
      });
    }
  }

  // JSON storage doesn't keep key order: show short identifying fields first and long content last.
  const rank = (key: string) =>
    (LEADING.indexOf(key) + 1 || LEADING.length + 1) + (TRAILING.includes(key) ? 100 + TRAILING.indexOf(key) : 0);
  const details = Object.entries(approval.details)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .sort(([a], [b]) => rank(a) - rank(b));

  return (
    <Box
      bg="surface"
      borderRadius="panel"
      boxShadow="panel"
      p="4"
      borderLeftWidth={pending ? "3px" : "0"}
      borderColor="status.warning.solid"
    >
      <Flex gap="3" align="flex-start">
        <Box asChild boxSize="5" mt="0.5" color={pending ? "status.warning.solid" : "textSubtle"} flexShrink={0}>
          <Hand aria-hidden />
        </Box>
        <Box flex="1" minW="0">
          <Flex gap="2" align="center" wrap="wrap" justify="space-between">
            <Text fontWeight="semibold">{approval.summary}</Text>
            <StatusBadge tone={RESOLVED[approval.status].tone} label={RESOLVED[approval.status].label} />
          </Flex>
          <Text fontSize="xs" color="textMuted" mt="0.5">
            {approval.agentName} · requested {formatRelative(approval.requestedAt)}
            {approval.resolvedBy ? ` · decided by ${approval.resolvedBy.displayName}` : ""}
          </Text>
          {showRun ? (
            <Text fontSize="sm" mt="1.5">
              Run:{" "}
              <Text asChild color="accent" fontWeight="medium">
                <NextLink href={`/runs/${approval.runId}`}>{approval.runObjective}</NextLink>
              </Text>
            </Text>
          ) : null}
          {details.length > 0 ? (
            <Stack gap="2" mt="3">
              {details.map(([key, value]) => (
                <Box key={key}>
                  <Text fontSize="xs" fontWeight="medium" color="textSubtle" mb="0.5">
                    {key}
                  </Text>
                  <Text
                    fontSize="sm"
                    whiteSpace="pre-wrap"
                    overflowWrap="anywhere"
                    bg="fillSubtle"
                    px="2.5"
                    py="1.5"
                    borderRadius="8px"
                    maxH="48"
                    overflowY="auto"
                  >
                    {typeof value === "string"
                      ? value
                      : Array.isArray(value) && value.every((item) => typeof item === "string")
                        ? value.join(", ")
                        : String(value)}
                  </Text>
                </Box>
              ))}
            </Stack>
          ) : null}
          {approval.note ? (
            <Text fontSize="sm" color="textMuted" mt="2">
              Note: {approval.note}
            </Text>
          ) : null}
          {pending && approval.kind === "resume" ? (
            // The agent needs the person's resume: uploading it is the answer, and the run continues.
            <Flex gap="2" mt="3" wrap="wrap" align="center" justify="flex-end">
              <Button size="sm" variant="outline" onClick={() => void decide("reject")} disabled={resolve.isPending}>
                <X aria-hidden /> Not now
              </Button>
              <ResumeUploadButton />
            </Flex>
          ) : pending ? (
            <Flex gap="2" mt="3" wrap="wrap" align="flex-end">
              <Textarea
                size="sm"
                flex="1"
                minW="40"
                rows={1}
                autoresize
                maxH="40"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional: what to change, or your own text to use"
                aria-label="Note for the agent"
                maxLength={4_000}
              />
              {/* With a note, rejecting means "redo it like this": the agent changes it and asks again. */}
              <Button size="sm" variant="outline" onClick={() => void decide("reject")} disabled={resolve.isPending}>
                {note.trim() ? (
                  <>
                    <PencilLine aria-hidden /> Ask for changes
                  </>
                ) : (
                  <>
                    <X aria-hidden /> Reject
                  </>
                )}
              </Button>
              <Button size="sm" onClick={() => void decide("approve")} loading={resolve.isPending}>
                <Check aria-hidden /> {note.trim() ? "Approve with note" : "Approve"}
              </Button>
            </Flex>
          ) : null}
        </Box>
      </Flex>
    </Box>
  );
}
