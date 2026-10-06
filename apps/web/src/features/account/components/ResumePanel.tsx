"use client";

import { RESUME_TYPES } from "@agentos/contracts";
import { Box, Button, Flex, Skeleton, Text } from "@chakra-ui/react";
import { FileText, Trash2 } from "lucide-react";
import { useState } from "react";
import { IconTile } from "@/components/data-display/IconTile";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ErrorState } from "@/components/feedback/ErrorState";
import { toaster } from "@/components/feedback/toaster";
import { GroupedList, GroupedRow, Panel } from "@/components/layout/Panel";
import { ApiRequestError } from "@/lib/api/client";
import { formatRelative } from "@/lib/formatting/time";
import { useRemoveResume, useResume } from "../api/queries";
import { ResumeUploadButton } from "./ResumeUploadButton";

const size = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** The resume agents fill job applications from (ADR 0014). Only its owner sees it. */
export function ResumePanel() {
  const resume = useResume();
  const remove = useRemoveResume();
  const [confirming, setConfirming] = useState(false);

  async function confirmRemove() {
    try {
      await remove.mutateAsync();
      setConfirming(false);
      toaster.success({ title: "Resume removed", description: "Agents will ask for one when they need it." });
    } catch (error) {
      toaster.error({
        title: "Couldn't remove the resume",
        description: error instanceof ApiRequestError ? error.message : undefined,
      });
    }
  }

  return (
    <Panel
      title="Resume"
      description="Agents that apply to jobs fill in forms from it, and ask you before anything else. Only you can see it; it's stored encrypted."
    >
      {resume.isPending ? (
        <Box p="4">
          <Skeleton h="12" />
        </Box>
      ) : resume.error ? (
        <Box p="4">
          <ErrorState
            title="Couldn't load your resume"
            message={resume.error.message}
            onRetry={() => void resume.refetch()}
          />
        </Box>
      ) : resume.data ? (
        <>
          <GroupedList label="Resume">
            <GroupedRow
              leading={<IconTile icon={FileText} size={9} />}
              wrap
              trailing={
                <Flex gap="2">
                  <ResumeUploadButton label="Replace" variant="outline" />
                  <Button size="sm" variant="ghost" onClick={() => setConfirming(true)} aria-label="Remove resume">
                    <Trash2 aria-hidden />
                  </Button>
                </Flex>
              }
            >
              <Text fontSize="sm" fontWeight="medium" truncate>
                {resume.data.fileName}
              </Text>
              <Text fontSize="xs" color="textMuted">
                {RESUME_TYPES[resume.data.contentType]} · {size(resume.data.size)} · updated{" "}
                {formatRelative(resume.data.updatedAt)}
              </Text>
            </GroupedRow>
          </GroupedList>
          <Box px="4" pb="4" pt="1">
            <Text fontSize="xs" fontWeight="medium" color="textSubtle" mb="1">
              What agents read from it
            </Text>
            <Text
              fontSize="sm"
              whiteSpace="pre-wrap"
              overflowWrap="anywhere"
              bg="fillSubtle"
              px="3"
              py="2"
              borderRadius="8px"
              maxH="40"
              overflowY="auto"
            >
              {resume.data.preview}
            </Text>
          </Box>
          <ConfirmDialog
            open={confirming}
            onOpenChange={setConfirming}
            title="Remove your resume?"
            description="Agents won't be able to fill in applications until you upload one again."
            confirmLabel="Remove"
            onConfirm={() => void confirmRemove()}
            pending={remove.isPending}
            destructive
          />
        </>
      ) : (
        <Flex align="center" gap="3" px="4" py="4" wrap="wrap">
          <IconTile icon={FileText} size={9} />
          <Box flex="1" minW="48">
            <Text fontSize="sm" fontWeight="medium">
              No resume yet
            </Text>
            <Text fontSize="xs" color="textMuted">
              PDF, Word (.docx) or text, up to 5 MB.
            </Text>
          </Box>
          <ResumeUploadButton />
        </Flex>
      )}
    </Panel>
  );
}
