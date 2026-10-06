"use client";

import { Box, Code, Flex, Text } from "@chakra-ui/react";
import { MonogramTile } from "@/components/data-display/IconTile";
import { GroupedList, GroupedRow, Panel } from "@/components/layout/Panel";
import { formatDate } from "@/lib/formatting/time";
import { useCurrentWorkspace } from "../current-workspace";

export function WorkspaceDetailsPanel() {
  const { current } = useCurrentWorkspace();
  if (!current) return null;
  const rows: [string, React.ReactNode][] = [
    [
      "Slug",
      <Code key="slug" fontSize="sm" bg="fillSubtle" borderRadius="6px">
        {current.slug}
      </Code>,
    ],
    ["Your role", current.role.charAt(0) + current.role.slice(1).toLowerCase()],
    ["Created", formatDate(current.createdAt)],
  ];
  return (
    <Panel title="Workspace" description="Use the slug with the CLI: dostack workspace use <slug>">
      <Flex align="center" gap="4" px="4" py="5" borderBottomWidth="0.5px" borderColor="separator">
        <MonogramTile text={current.name} size={9} />
        <Text fontSize="lg" fontWeight="semibold" letterSpacing="title" truncate>
          {current.name}
        </Text>
      </Flex>
      <GroupedList label="Workspace details">
        {rows.map(([label, value]) => (
          <GroupedRow
            key={label}
            trailing={
              <Box fontSize="sm" color="textMuted" textAlign="right">
                {value}
              </Box>
            }
          >
            <Text fontSize="sm">{label}</Text>
          </GroupedRow>
        ))}
      </GroupedList>
    </Panel>
  );
}
