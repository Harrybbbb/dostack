"use client";

import { Box, Flex, Menu, Portal, Skeleton, Text } from "@chakra-ui/react";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { useState } from "react";
import { MonogramTile } from "@/components/data-display/IconTile";
import { useCurrentWorkspace } from "../current-workspace";
import { CreateWorkspaceDialog } from "./CreateWorkspaceDialog";

const ROLE_LABEL = { OWNER: "Owner", ADMIN: "Admin", MEMBER: "Member" } as const;

export function WorkspaceSwitcher() {
  const { workspaces, current, select, isPending } = useCurrentWorkspace();
  const [creating, setCreating] = useState(false);

  if (isPending) return <Skeleton h="12" borderRadius="12px" />;

  return (
    <>
      <Menu.Root
        positioning={{ placement: "bottom-start", sameWidth: true, gutter: 6 }}
        onSelect={({ value }) => (value === "__create" ? setCreating(true) : select(value))}
      >
        <Menu.Trigger asChild>
          <Flex
            as="button"
            w="full"
            align="center"
            gap="2.5"
            p="2"
            borderRadius="12px"
            bg="surface"
            boxShadow="pill"
            textAlign="left"
            color="text"
            transition="transform {durations.fast}, box-shadow {durations.fast}"
            _hover={{ boxShadow: "elevated" }}
            _active={{ transform: "scale(0.98)" }}
            _expanded={{ boxShadow: "elevated" }}
            _focusVisible={{ outline: "2px solid", outlineColor: "focusRing" }}
            aria-label={current ? `Workspace: ${current.name}. Switch workspace` : "Choose a workspace"}
          >
            <MonogramTile text={current?.name ?? "?"} size={8} />
            <Box flex="1" minW="0">
              <Text fontSize="sm" fontWeight="semibold" truncate>
                {current?.name ?? "No workspace"}
              </Text>
              <Text fontSize="xs" color="textSubtle" truncate>
                {current ? ROLE_LABEL[current.role] : "Create one to get started"}
              </Text>
            </Box>
            <Box asChild boxSize="4" color="textSubtle">
              <ChevronsUpDown aria-hidden />
            </Box>
          </Flex>
        </Menu.Trigger>
        <Portal>
          <Menu.Positioner>
            <Menu.Content minW="60">
              {workspaces.length ? (
                <Menu.ItemGroup>
                  <Menu.ItemGroupLabel>Workspaces</Menu.ItemGroupLabel>
                  {workspaces.map((w) => (
                    <Menu.Item key={w.id} value={w.id}>
                      <MonogramTile text={w.name} size={6} />
                      <Box flex="1" minW="0">
                        <Text truncate fontWeight="medium">
                          {w.name}
                        </Text>
                        <Text fontSize="xs" opacity={0.7} fontFamily="mono" truncate>
                          {w.slug}
                        </Text>
                      </Box>
                      {w.id === current?.id ? (
                        <Box asChild boxSize="4">
                          <Check aria-label="Current workspace" strokeWidth={2.5} />
                        </Box>
                      ) : null}
                    </Menu.Item>
                  ))}
                </Menu.ItemGroup>
              ) : null}
              {workspaces.length ? <Menu.Separator /> : null}
              <Menu.Item value="__create">
                <Flex boxSize="6" align="center" justify="center" borderRadius="squircle" bg="fill">
                  <Box asChild boxSize="3.5">
                    <Plus aria-hidden strokeWidth={2.5} />
                  </Box>
                </Flex>
                New workspace…
              </Menu.Item>
            </Menu.Content>
          </Menu.Positioner>
        </Portal>
      </Menu.Root>
      <CreateWorkspaceDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}
