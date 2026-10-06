"use client";

import { Box, type BoxProps, Flex, Heading, Text } from "@chakra-ui/react";
import { ChevronRight } from "lucide-react";
import { motion } from "motion/react";
import { type ReactNode } from "react";
import { entranceInitial } from "@/components/motion/hydration";
import { Reveal } from "@/components/motion/PageTransition";
import { rowExit, rowIn, stagger } from "@/components/motion/variants";
import { rowHoverable } from "@/theme/interactions";

interface PanelProps extends Omit<BoxProps, "title"> {
  title: string;
  description?: ReactNode;
  headerAside?: ReactNode;
  children: ReactNode;
}

/**
 * An iOS "inset grouped" section: title and footnote sit outside a white,
 * rounded card whose rows are divided by inset hairlines.
 */
export function Panel({ title, description, headerAside, children, ...rest }: PanelProps) {
  const headingId = `panel-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return (
    <Reveal>
      <Box as="section" aria-labelledby={headingId} {...rest}>
        <Flex px="1" mb="2.5" gap="3" align="flex-end" justify="space-between" wrap="wrap">
          <Box minW="0">
            <Heading as="h2" id={headingId} fontSize="md" fontWeight="semibold" letterSpacing="title">
              {title}
            </Heading>
            {description ? (
              <Text mt="0.5" fontSize="sm" color="textMuted">
                {description}
              </Text>
            ) : null}
          </Box>
          {headerAside}
        </Flex>
        <Box bg="surface" borderRadius="panel" boxShadow="panel" overflow="hidden" isolation="isolate">
          {children}
        </Box>
      </Box>
    </Reveal>
  );
}

/** List container whose rows cascade in. */
export function GroupedList({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <Box asChild listStyleType="none" m="0" p="0">
      <motion.ul aria-label={label} initial={entranceInitial("hidden")} animate="show" variants={stagger(0.04)}>
        {children}
      </motion.ul>
    </Box>
  );
}

interface GroupedRowProps {
  children: ReactNode;
  /** Leading element (icon tile, avatar). The separator starts after it, like iOS. */
  leading?: ReactNode;
  trailing?: ReactNode;
  wrap?: boolean;
  /** The row is one big link or button: it highlights on hover and nudges its `RowChevron`. */
  interactive?: boolean;
}

/** A row in a grouped list, with an inset hairline separator above all but the first. */
export function GroupedRow({ children, leading, trailing, wrap, interactive }: GroupedRowProps) {
  return (
    <Flex
      asChild
      className={interactive ? "group" : undefined}
      {...(interactive ? rowHoverable : {})}
      position="relative"
      align="center"
      gap="3"
      px="4"
      py="3"
      minH="14"
      wrap={wrap ? "wrap" : "nowrap"}
      _notFirst={{
        _before: {
          content: '""',
          position: "absolute",
          top: "0",
          right: "0",
          left: leading ? "14" : "4",
          borderTopWidth: "0.5px",
          borderColor: "separator",
        },
      }}
    >
      <motion.li variants={rowIn} layout="position" exit={rowExit}>
        {leading}
        <Box flex="1" minW="0">
          {children}
        </Box>
        {trailing}
      </motion.li>
    </Flex>
  );
}

/** Disclosure chevron for interactive rows; slides right while its row is hovered. */
export function RowChevron() {
  return (
    <Box
      asChild
      boxSize="4"
      color="textSubtle"
      transition="transform {durations.moderate} {easings.emphasized}, color {durations.fast}"
      _groupHover={{ transform: "translateX(3px)", color: "textMuted" }}
    >
      <ChevronRight aria-hidden />
    </Box>
  );
}
