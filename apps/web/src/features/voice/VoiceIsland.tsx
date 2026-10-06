"use client";

import { Box, Flex, IconButton, Portal, Text } from "@chakra-ui/react";
import { Mic, Square } from "lucide-react";
import { motion } from "motion/react";
import { useVoice } from "./VoiceProvider";
import { springs } from "@/theme/motion";

const BARS = [0.55, 0.85, 1, 0.75, 0.5];

/** Five bars that follow the microphone level (static under reduced motion via CSS). */
function LevelMeter({ level, active }: { level: number; active: boolean }) {
  return (
    <Flex align="center" gap="0.5" h="4" aria-hidden>
      {BARS.map((weight, index) => (
        <Box
          key={index}
          w="3px"
          borderRadius="full"
          bg={active ? "island.fg" : "island.fgMuted"}
          h="full"
          transformOrigin="center"
          transition="transform 90ms linear"
          style={{ transform: `scaleY(${Math.max(0.18, Math.min(1, level * weight * 1.6))})` }}
          css={{ "@media (prefers-reduced-motion: reduce)": { transition: "none" } }}
        />
      ))}
    </Flex>
  );
}

/**
 * While voice is on: a Dynamic Island–style pill at the bottom of every page with live captions of what's
 * being heard, the last thing acted on, and a stop button. Shares the toast's dark material.
 */
export function VoiceIsland() {
  const { status, target, caption, level, heard, pending, stop } = useVoice();
  if (status === "idle" || !target) return null;

  const connecting = status === "connecting";
  const name = target.agent?.name;
  const stopping = status === "stopping";
  // While a new request is still being spoken, show all of it: it starts once they pause.
  const line = caption
    ? [pending, caption].filter(Boolean).join(" ")
    : pending
      ? pending
      : heard
        ? `“${heard}”`
        : connecting
          ? "Connecting…"
          : stopping
            ? "Finishing up…"
            : name
              ? `Listening. Tell ${name} what to do.`
              : "Listening. Say an agent’s name and what to do.";

  return (
    <Portal>
      <Box
        position="fixed"
        insetInline="0"
        bottom={{ base: "4", md: "6" }}
        zIndex="toast"
        display="flex"
        justifyContent="center"
        px="4"
        pointerEvents="none"
      >
        <motion.div
          initial={{ opacity: 0, y: 16, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={springs.gentle}
          style={{ pointerEvents: "auto", maxWidth: "100%" }}
        >
          <Flex
            role="status"
            aria-live="polite"
            aria-label={name ? `Voice: talking to ${name}` : "Voice: talking to any agent"}
            align="center"
            gap="3"
            bg="island.bg"
            color="island.fg"
            borderRadius="full"
            boxShadow="island"
            borderWidth="1px"
            borderColor="island.edge"
            pl="3.5"
            pr="1.5"
            py="1.5"
            w={{ base: "calc(100vw - 32px)", md: "md" }}
            maxW="full"
          >
            <Box asChild boxSize="4" flexShrink={0} color={connecting ? "island.fgMuted" : "island.fg"}>
              <Mic aria-hidden strokeWidth={2.25} />
            </Box>
            <LevelMeter level={level} active={status === "listening"} />
            <Box minW="0" flex="1">
              <Text fontSize="2xs" color="island.fgMuted" lineHeight="1.2" truncate>
                {pending && !caption
                  ? "Starting when you pause…"
                  : heard && !caption && name
                    ? `Sent to ${name}`
                    : (name ?? "Any agent")}
              </Text>
              <Text
                fontSize="sm"
                fontWeight="medium"
                lineHeight="1.35"
                truncate
                color={caption || heard || pending ? "island.fg" : "island.fgMuted"}
              >
                {line}
              </Text>
            </Box>
            <IconButton
              aria-label="Stop listening"
              title="Stop listening"
              size="sm"
              borderRadius="full"
              bg="island.fill"
              color="island.fg"
              _hover={{ bg: "island.fillHover" }}
              onClick={stop}
              disabled={stopping}
              data-cursor="target"
            >
              <Square aria-hidden fill="currentColor" />
            </IconButton>
          </Flex>
        </motion.div>
      </Box>
    </Portal>
  );
}
