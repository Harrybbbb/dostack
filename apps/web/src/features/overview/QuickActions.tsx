"use client";

import { Box, Flex, Grid, Text } from "@chakra-ui/react";
import { ArrowUpRight, Bot, CheckCheck, type LucideIcon, Play, Plug } from "lucide-react";
import NextLink from "next/link";
import { IconTile } from "@/components/data-display/IconTile";
import { interactiveCard, trackSpotlight } from "@/components/layout/spotlight";
import { Reveal } from "@/components/motion/PageTransition";
import { useApprovals } from "@/features/runs/api/queries";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";

interface Action {
  href: string;
  title: string;
  description: string;
  icon: LucideIcon;
}

function ActionCard({ action }: { action: Action }) {
  return (
    <Flex
      asChild
      {...interactiveCard}
      className="group"
      direction="column"
      gap="3"
      p={{ base: "3.5", md: "4" }}
      bg="surface"
      borderRadius="panel"
      boxShadow="panel"
      onPointerMove={trackSpotlight}
      _focusVisible={{ outline: "2px solid", outlineColor: "focusRing", outlineOffset: "2px" }}
    >
      <NextLink href={action.href}>
        <Flex align="center" justify="space-between">
          <IconTile icon={action.icon} size={9} />
          <Box
            asChild
            boxSize="4"
            color="textSubtle"
            transition="transform {durations.moderate} {easings.emphasized}, color {durations.fast}"
            _groupHover={{ transform: "translate(2px, -2px)", color: "accent" }}
          >
            <ArrowUpRight aria-hidden />
          </Box>
        </Flex>
        <Box>
          <Text fontWeight="semibold" letterSpacing="title">
            {action.title}
          </Text>
          <Text fontSize={{ base: "xs", md: "sm" }} color="textMuted" lineClamp={2}>
            {action.description}
          </Text>
        </Box>
      </NextLink>
    </Flex>
  );
}

/** Shortcuts to the things people do most, on the overview. */
export function QuickActions() {
  const { current } = useCurrentWorkspace();
  const approvals = useApprovals(current?.id, "PENDING", { refetchInterval: 15_000 });
  const waiting = approvals.data?.items.length ?? 0;

  const actions: Action[] = [
    {
      href: "/agents/new",
      title: "New agent",
      description: "Name it and describe its job.",
      icon: Bot,
    },
    {
      href: "/agents",
      title: "Start a run",
      description: "Pick an agent and tell it what to do.",
      icon: Play,
    },
    {
      href: "/approvals",
      title: "Approvals",
      description:
        waiting > 0
          ? `${approvals.data?.nextCursor ? "100+" : waiting} waiting for a decision.`
          : "Nothing waiting right now.",
      icon: CheckCheck,
    },
    {
      href: "/integrations",
      title: "Integrations",
      description: "Connect GitHub for pull request reviews.",
      icon: Plug,
    },
  ];

  return (
    <Reveal>
      <Grid
        as="nav"
        aria-label="Quick actions"
        templateColumns={{ base: "repeat(2, minmax(0, 1fr))", xl: "repeat(4, minmax(0, 1fr))" }}
        gap={{ base: "3", md: "4" }}
        mb="8"
      >
        {actions.map((action) => (
          <ActionCard key={action.href} action={action} />
        ))}
      </Grid>
    </Reveal>
  );
}
