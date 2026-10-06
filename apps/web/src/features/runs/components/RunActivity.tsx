"use client";

import { type RunEvent } from "@agentos/contracts";
import { Box, Code, Flex, Stack, Text } from "@chakra-ui/react";
import {
  ArrowRight,
  Ban,
  CircleAlert,
  CircleCheck,
  Hand,
  ListTree,
  type LucideIcon,
  MessageSquare,
  Mic,
  Play,
  ShieldCheck,
  Sparkles,
  User,
} from "lucide-react";
import { motion } from "motion/react";
import { entranceInitial } from "@/components/motion/hydration";
import { rowIn } from "@/components/motion/variants";

interface Line {
  icon: LucideIcon;
  tone: string;
  text: string;
  detail?: string;
  /** Something the person said, shown as their words rather than as output. */
  quote?: string;
}

const str = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Turns a run event into one line a person cares about, or null to leave it out. The API already strips
 * internal names; this also skips bookkeeping (status ticks, step transitions) the steps panel covers.
 */
export function describeEvent(event: RunEvent): Line | null {
  const p = event.payload;
  switch (event.type) {
    case "run.created":
      return { icon: Play, tone: "textSubtle", text: "Started" };
    case "run.status":
      if (p.to === "WAITING_FOR_APPROVAL")
        return { icon: Hand, tone: "status.warning.solid", text: "Waiting for your approval" };
      if (p.to === "CANCELLED") return { icon: Ban, tone: "textSubtle", text: "Stopped" };
      if (p.to === "TIMED_OUT") return { icon: CircleAlert, tone: "status.error.solid", text: "Ran out of time" };
      return null;
    case "plan.created": {
      const tasks = Array.isArray(p.tasks) ? (p.tasks as { title?: string }[]) : [];
      if (tasks.length < 2) return null;
      return {
        icon: ListTree,
        tone: "accent",
        text: `Planned ${tasks.length} steps`,
        detail: tasks.map((t, i) => `${i + 1}. ${t.title ?? ""}`).join("\n"),
      };
    }
    case "model.message":
      return { icon: MessageSquare, tone: "text", text: str(p.text) };
    case "action.started":
      return { icon: Sparkles, tone: "accent", text: str(p.text) };
    case "action.finished":
      return p.ok ? null : { icon: CircleAlert, tone: "status.error.solid", text: `Couldn't finish: ${str(p.text)}` };
    case "approval.requested":
      return { icon: Hand, tone: "status.warning.solid", text: `Needs your approval: ${str(p.summary)}` };
    case "approval.resolved":
      if (p.status === "CANCELLED") return { icon: Ban, tone: "textSubtle", text: "Approval withdrawn" };
      return {
        icon: p.status === "APPROVED" ? ShieldCheck : Ban,
        tone: p.status === "APPROVED" ? "status.success.solid" : "status.error.solid",
        text: p.status === "APPROVED" ? "Approved" : "Rejected",
      };
    case "run.agent":
      return { icon: ArrowRight, tone: "textSubtle", text: `Handed to ${str(p.name)}` };
    case "user.message":
      return {
        icon: p.source === "VOICE" ? Mic : User,
        tone: "accent",
        text: p.source === "VOICE" ? "You said" : "You",
        quote: str(p.text),
      };
    case "run.summary":
      return { icon: CircleCheck, tone: "status.success.solid", text: "Result", detail: str(p.text) };
    case "run.error":
      return { icon: CircleAlert, tone: "status.error.solid", text: str(p.message) };
    default:
      return null;
  }
}

const time = (iso: string) =>
  new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(iso));

export function RunActivity({ events }: { events: RunEvent[] }) {
  if (events.length === 0) {
    return (
      <Text fontSize="sm" color="textMuted" p="4">
        Waiting for the first event…
      </Text>
    );
  }
  return (
    <Stack as="ol" gap="0" py="2" listStyleType="none" aria-label="Run activity" aria-live="polite">
      {events.map((event) => {
        const line = describeEvent(event);
        if (!line) return null;
        return (
          <Flex
            asChild
            key={event.sequence}
            position="relative"
            gap="3"
            px="4"
            py="2"
            align="flex-start"
            // The timeline rail runs through the icon centers (16px padding + half of the 28px icon).
            _before={{
              content: '""',
              position: "absolute",
              left: "29.5px",
              top: "0",
              bottom: "0",
              w: "1px",
              bg: "border.strong",
            }}
            _first={{ _before: { top: "22px" } }}
            _last={{ _before: { bottom: "auto", h: "22px" } }}
            css={{ "&:only-child::before": { display: "none" } }}
          >
            <motion.li initial={entranceInitial("hidden")} animate="show" variants={rowIn}>
              <Flex
                position="relative"
                boxSize="7"
                flexShrink={0}
                align="center"
                justify="center"
                borderRadius="full"
                bg="surfaceElevated"
                borderWidth="1px"
                borderColor="border.strong"
                boxShadow="pill"
                color={line.tone}
              >
                <Box asChild boxSize="3.5">
                  <line.icon aria-hidden />
                </Box>
              </Flex>
              <Box flex="1" minW="0" pt="1">
                <Text fontSize="sm" whiteSpace="pre-wrap" overflowWrap="anywhere">
                  {line.text}
                </Text>
                {line.quote ? (
                  <Text
                    mt="1.5"
                    fontSize="sm"
                    whiteSpace="pre-wrap"
                    overflowWrap="anywhere"
                    bg="fillSubtle"
                    px="3"
                    py="2"
                    borderRadius="12px"
                    borderTopLeftRadius="4px"
                  >
                    {line.quote}
                  </Text>
                ) : null}
                {line.detail ? (
                  <Code
                    display="block"
                    mt="1.5"
                    whiteSpace="pre-wrap"
                    overflowWrap="anywhere"
                    fontSize="xs"
                    bg="fillSubtle"
                    color="textMuted"
                    p="2"
                    borderRadius="8px"
                    maxH="40"
                    overflowY="auto"
                  >
                    {line.detail}
                  </Code>
                ) : null}
              </Box>
              <Text asChild fontSize="xs" color="textSubtle" flexShrink={0} pt="1.5" fontVariantNumeric="tabular-nums">
                <time dateTime={event.createdAt}>{time(event.createdAt)}</time>
              </Text>
            </motion.li>
          </Flex>
        );
      })}
    </Stack>
  );
}
