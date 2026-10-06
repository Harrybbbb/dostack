"use client";

import { Box, IconButton } from "@chakra-ui/react";
import { Moon, Sun } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type MouseEvent, useSyncExternalStore } from "react";
import { swap } from "@/components/motion/variants";
import { setThemePreference, useColorMode } from "./color-mode";

const noopSubscribe = () => () => {};

/**
 * Switches between light and dark; the new appearance spreads out from the
 * button. "Follow the system" lives in the user menu, Settings and ⌘K.
 */
export function ThemeToggle() {
  const { resolved } = useColorMode();
  // The server can't know the theme, so the icon appears once mounted (no wrong-icon flash).
  const mounted = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
  const next = resolved === "dark" ? "light" : "dark";

  function onClick(event: MouseEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    setThemePreference(next, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
  }

  return (
    <IconButton
      aria-label={`Switch to ${next} appearance`}
      title={`Switch to ${next} appearance`}
      variant="ghost"
      size="sm"
      borderRadius="full"
      color="textMuted"
      _hover={{ color: "text", bg: "fillSubtle" }}
      onClick={onClick}
      overflow="hidden"
    >
      <AnimatePresence mode="popLayout" initial={false}>
        {mounted ? (
          <Box asChild key={resolved} display="inline-flex">
            <motion.span variants={swap} initial="hidden" animate="show" exit="exit">
              {resolved === "dark" ? <Moon aria-hidden /> : <Sun aria-hidden />}
            </motion.span>
          </Box>
        ) : null}
      </AnimatePresence>
    </IconButton>
  );
}
