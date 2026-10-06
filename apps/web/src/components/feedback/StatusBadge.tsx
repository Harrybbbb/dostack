"use client";

import { Box, HStack, Text } from "@chakra-ui/react";
import { AnimatePresence, motion } from "motion/react";

export type StatusTone = "success" | "warning" | "error" | "info" | "pending";

/** Tinted pill with a status dot. The label carries the meaning; color only reinforces it. */
export function StatusBadge({ tone, label }: { tone: StatusTone; label: string }) {
  return (
    <HStack
      as="span"
      display="inline-flex"
      gap="1.5"
      pl="2"
      pr="2.5"
      h="6"
      borderRadius="full"
      bg={`status.${tone}.bg`}
      color={`status.${tone}.fg`}
      fontSize="xs"
      fontWeight="semibold"
      flexShrink={0}
      transition="background-color {durations.moderate}, color {durations.moderate}"
    >
      <Box position="relative" boxSize="1.5" aria-hidden>
        <Box position="absolute" inset="0" borderRadius="full" bg={`status.${tone}.solid`} />
        {tone === "success" || tone === "info" ? (
          <Box
            position="absolute"
            inset="0"
            borderRadius="full"
            bg={`status.${tone}.solid`}
            animation="ping 2.4s cubic-bezier(0, 0, 0.2, 1) infinite"
            opacity={0.5}
          />
        ) : null}
      </Box>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={label}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
        >
          <Text as="span">{label}</Text>
        </motion.span>
      </AnimatePresence>
    </HStack>
  );
}
