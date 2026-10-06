"use client";

import { type Agent } from "@agentos/contracts";
import { Badge, Box, Flex, HStack, Text } from "@chakra-ui/react";
import { motion } from "motion/react";
import NextLink from "next/link";
import { MonogramTile } from "@/components/data-display/IconTile";
import { interactiveCard, trackSpotlight } from "@/components/layout/spotlight";
import { rowIn } from "@/components/motion/variants";
import { formatRelative } from "@/lib/formatting/time";
import { AgentActionsMenu } from "./AgentActionsMenu";

export function AgentCard({ agent }: { agent: Agent }) {
  const archived = agent.status === "ARCHIVED";
  return (
    <Box asChild>
      <motion.li variants={rowIn} layout="position">
        <Flex
          {...interactiveCard}
          direction="column"
          gap="3"
          h="full"
          p="5"
          bg="surface"
          borderRadius="panel"
          boxShadow="panel"
          onPointerMove={trackSpotlight}
          _focusWithin={{ outline: "2px solid", outlineColor: "focusRing", outlineOffset: "2px" }}
          opacity={archived ? 0.85 : 1}
        >
          <Flex align="flex-start" gap="3">
            <Box filter={archived ? "grayscale(1)" : undefined}>
              <MonogramTile text={agent.name} size={10} />
            </Box>
            <Box flex="1" minW="0">
              {/* The title link stretches over the card; the actions menu sits above it. */}
              <Text
                asChild
                fontWeight="semibold"
                letterSpacing="title"
                lineClamp={1}
                _focusVisible={{ outline: "none" }}
                _after={{ content: '""', position: "absolute", inset: "0", borderRadius: "panel" }}
              >
                <NextLink href={`/agents/${agent.id}`}>{agent.name}</NextLink>
              </Text>
              <Text fontSize="xs" color="textSubtle" truncate>
                {agent.createdBy ? `By ${agent.createdBy.displayName}` : "Creator removed"}
              </Text>
            </Box>
            <HStack gap="1" position="relative" zIndex="1" flexShrink={0}>
              {archived ? (
                <Badge size="sm" variant="subtle" colorPalette="gray">
                  Archived
                </Badge>
              ) : null}
              <AgentActionsMenu agent={agent} showOpen />
            </HStack>
          </Flex>

          <Text fontSize="sm" color={agent.description ? "textMuted" : "textSubtle"} lineClamp={3} minH="15">
            {agent.description || "No description."}
          </Text>

          <Text mt="auto" pt="1" fontSize="xs" color="textSubtle" truncate>
            {archived && agent.archivedAt
              ? `Archived ${formatRelative(agent.archivedAt)}`
              : `Edited ${formatRelative(agent.updatedAt)}`}{" "}
            · v{agent.version}
          </Text>
        </Flex>
      </motion.li>
    </Box>
  );
}
