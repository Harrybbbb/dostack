"use client";

import { Box, Flex, Stack, Switch, Text } from "@chakra-ui/react";
import { Check, ShieldAlert, Terminal } from "lucide-react";
import { IconTile } from "@/components/data-display/IconTile";
import { toaster } from "@/components/feedback/toaster";
import { GroupedList, GroupedRow, Panel } from "@/components/layout/Panel";
import { useUpdateWorkspace } from "../api/queries";
import { useCurrentWorkspace } from "../current-workspace";

const ALWAYS_FREE = [
  "Open apps and web pages",
  "Play videos and music on YouTube",
  "Create files, notes and reminders",
];
const ALWAYS_ASKS = [
  "Post GitHub comments and reviews",
  "Let Claude Code change your code",
  "Run PowerShell scripts on Windows",
];

function Bullets({ items, icon: Icon, tone }: { items: string[]; icon: typeof Check; tone: string }) {
  return (
    <Stack gap="1" mt="1.5">
      {items.map((item) => (
        <Flex key={item} gap="2" align="center" fontSize="xs" color="textMuted">
          <Box asChild boxSize="3.5" color={tone} flexShrink={0}>
            <Icon aria-hidden />
          </Box>
          {item}
        </Flex>
      ))}
    </Stack>
  );
}

/** What agents may do without asking. Only the owner can change it. */
export function AgentPermissionsPanel() {
  const { current } = useCurrentWorkspace();
  const update = useUpdateWorkspace(current?.id ?? "");
  if (!current) return null;
  const isOwner = current.role === "OWNER";
  const on = current.autoApproveScripts;

  return (
    <Panel
      title="Agent permissions"
      description="What agents in this workspace may do without asking first. Everything still shows in each run's activity."
    >
      <GroupedList label="Agent permissions">
        <GroupedRow
          leading={<IconTile icon={Terminal} size={8} />}
          trailing={
            <Switch.Root
              checked={on}
              disabled={!isOwner || update.isPending}
              onCheckedChange={({ checked }) =>
                void update.mutateAsync({ autoApproveScripts: checked }).then(
                  () =>
                    toaster.success({
                      title: checked ? "Mac scripts run without asking" : "Agents ask before Mac scripts",
                    }),
                  () => toaster.error({ title: "Couldn't change the setting" }),
                )
              }
            >
              <Switch.HiddenInput aria-label="Run Mac scripts without asking" />
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Root>
          }
        >
          <Text fontSize="sm" fontWeight="medium">
            Run Mac scripts without asking
          </Text>
          <Text fontSize="xs" color="textMuted">
            Lets agents run AppleScript on the Mac doing the work (for things no built-in tool covers, like changing the
            volume). Scripts can do anything your Mac account can, so turn this on only if you trust what you ask your
            agents to do. PowerShell scripts on a Windows PC always ask first.
            {isOwner ? "" : " Only the workspace owner can change this."}
          </Text>
        </GroupedRow>
        <GroupedRow leading={<IconTile icon={Check} size={8} />}>
          <Text fontSize="sm" fontWeight="medium">
            Always without asking
          </Text>
          <Bullets items={ALWAYS_FREE} icon={Check} tone="status.success.solid" />
        </GroupedRow>
        <GroupedRow leading={<IconTile icon={ShieldAlert} size={8} />}>
          <Text fontSize="sm" fontWeight="medium">
            Always asks you first
          </Text>
          <Bullets items={ALWAYS_ASKS} icon={ShieldAlert} tone="status.warning.solid" />
        </GroupedRow>
      </GroupedList>
    </Panel>
  );
}
