"use client";

import { Box, Flex, Grid, Text } from "@chakra-ui/react";
import { motion } from "motion/react";
import { type MouseEvent } from "react";
import { Panel } from "@/components/layout/Panel";
import {
  setThemePreference,
  THEME_PREFERENCES,
  type ThemePreference,
  useColorMode,
} from "@/components/theme/color-mode";
import { focusRing, pressable } from "@/theme/interactions";
import { springs } from "@/theme/motion";

const LABELS: Record<ThemePreference, string> = { system: "System", light: "Light", dark: "Dark" };

/** A miniature window in one appearance. */
function Miniature({ theme }: { theme: "light" | "dark" }) {
  const light = theme === "light";
  return (
    <Flex position="absolute" inset="0" bg={light ? "gray.50" : "ink.0"}>
      <Box w="30%" bg={light ? "gray.150" : "ink.1"} p="1.5">
        <Box h="1.5" w="70%" borderRadius="full" bg="system.blue" mb="1.5" />
        <Box h="1" w="80%" borderRadius="full" bg={light ? "gray.300" : "ink.4"} mb="1" />
        <Box h="1" w="60%" borderRadius="full" bg={light ? "gray.300" : "ink.4"} />
      </Box>
      <Box flex="1" p="2">
        <Box h="1.5" w="45%" borderRadius="full" bg={light ? "gray.800" : "gray.300"} mb="2" />
        <Box h="8" borderRadius="6px" bg={light ? "white" : "ink.3"} boxShadow={light ? "pill" : undefined} />
      </Box>
    </Flex>
  );
}

function ThemeOption({
  value,
  selected,
  onSelect,
}: {
  value: ThemePreference;
  selected: boolean;
  onSelect: (event: MouseEvent<HTMLElement>) => void;
}) {
  return (
    <Flex
      as="button"
      role="radio"
      aria-checked={selected}
      direction="column"
      align="center"
      gap="2"
      onClick={onSelect}
      {...pressable}
      _active={{ transform: "scale(0.97)" }}
      borderRadius="12px"
      {...focusRing}
    >
      <Box position="relative" w="full" aspectRatio="16 / 10" p="3px">
        {selected ? (
          <Box asChild position="absolute" inset="0" borderRadius="12px" borderWidth="2.5px" borderColor="accent">
            <motion.span layoutId="appearance-ring" transition={springs.smooth} />
          </Box>
        ) : null}
        <Box position="relative" h="full" borderRadius="9px" overflow="hidden" boxShadow="pill" aria-hidden>
          {value === "system" ? (
            <>
              <Miniature theme="light" />
              <Box position="absolute" inset="0" clipPath="polygon(55% 0, 100% 0, 100% 100%, 45% 100%)">
                <Miniature theme="dark" />
              </Box>
            </>
          ) : (
            <Miniature theme={value} />
          )}
        </Box>
      </Box>
      <Text fontSize="sm" fontWeight={selected ? "semibold" : "medium"} color={selected ? "text" : "textMuted"}>
        {LABELS[value]}
      </Text>
    </Flex>
  );
}

export function AppearancePanel() {
  const { preference } = useColorMode();

  return (
    <Panel title="Appearance" description="Saved in this browser.">
      <Box px="4" py="4">
        <Grid
          role="radiogroup"
          aria-label="Appearance"
          templateColumns="repeat(3, minmax(0, 1fr))"
          gap={{ base: "3", sm: "5" }}
          maxW="md"
        >
          {THEME_PREFERENCES.map((value) => (
            <ThemeOption
              key={value}
              value={value}
              selected={preference === value}
              onSelect={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setThemePreference(value, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
              }}
            />
          ))}
        </Grid>
      </Box>
    </Panel>
  );
}
