"use client";

import { Box, Flex, Heading, Stack, Text } from "@chakra-ui/react";
import { type LucideIcon } from "lucide-react";
import { motion } from "motion/react";
import { type ReactNode } from "react";
import { IconTile } from "@/components/data-display/IconTile";
import { entranceInitial } from "@/components/motion/hydration";
import { springs } from "@/theme/motion";

/**
 * The one empty/zero-results treatment: an icon tile in a soft halo, a
 * title, a line of guidance and an optional action. `inset` renders it
 * inside an existing panel; otherwise it brings its own card.
 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  inset,
}: {
  icon: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  inset?: boolean;
}) {
  return (
    <Stack
      align="center"
      textAlign="center"
      gap="2"
      py={inset ? "8" : "14"}
      px="6"
      {...(inset ? {} : { bg: "surface", borderRadius: "sheet", boxShadow: "panel" })}
    >
      <motion.div
        initial={entranceInitial("hidden")}
        animate="show"
        variants={{
          hidden: { scale: 0.6, opacity: 0, rotate: -8 },
          show: { scale: 1, opacity: 1, rotate: 0, transition: springs.pop },
        }}
      >
        <Flex
          boxSize="16"
          mb="2"
          align="center"
          justify="center"
          borderRadius="full"
          bg="fillSubtle"
          position="relative"
        >
          <Box
            position="absolute"
            inset="-6px"
            borderRadius="full"
            borderWidth="1px"
            borderColor="separator"
            aria-hidden
          />
          <IconTile icon={icon} size={10} />
        </Flex>
      </motion.div>
      <Heading as="h2" fontSize={inset ? "md" : "xl"} fontWeight={inset ? "semibold" : "bold"} letterSpacing="title">
        {title}
      </Heading>
      {description ? (
        <Text color="textMuted" maxW="md" fontSize="sm">
          {description}
        </Text>
      ) : null}
      {action ? <Box mt="3">{action}</Box> : null}
    </Stack>
  );
}
