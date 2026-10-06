"use client";

import { Box, Flex, Skeleton, Text } from "@chakra-ui/react";
import { Avatar } from "@/components/data-display/Avatar";
import { ErrorState } from "@/components/feedback/ErrorState";
import { GroupedList, GroupedRow, Panel } from "@/components/layout/Panel";
import { formatDate } from "@/lib/formatting/time";
import { useMe } from "../api/queries";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <GroupedRow
      trailing={
        <Box textAlign="right" minW="0" maxW="65%">
          {children}
        </Box>
      }
    >
      <Text fontSize="sm">{label}</Text>
    </GroupedRow>
  );
}

export function ProfilePanel() {
  const me = useMe();
  return (
    <Panel title="Profile">
      {me.isPending ? (
        <Box p="4">
          <Skeleton h="16" />
        </Box>
      ) : me.error ? (
        <Box p="4">
          <ErrorState title="Couldn't load your profile" message={me.error.message} onRetry={() => void me.refetch()} />
        </Box>
      ) : (
        <>
          <Flex align="center" gap="4" px="4" py="5" borderBottomWidth="0.5px" borderColor="separator">
            <Avatar name={me.data.displayName} size={10} />
            <Box minW="0">
              <Text fontSize="lg" fontWeight="semibold" letterSpacing="title" truncate>
                {me.data.displayName}
              </Text>
              <Text fontSize="sm" color="textMuted" truncate>
                {me.data.email}
              </Text>
            </Box>
          </Flex>
          <GroupedList label="Profile details">
            <Field label="Member since">
              <Text fontSize="sm" color="textMuted">
                {formatDate(me.data.createdAt)}
              </Text>
            </Field>
          </GroupedList>
        </>
      )}
    </Panel>
  );
}
