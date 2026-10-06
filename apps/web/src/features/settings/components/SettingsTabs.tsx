"use client";

import { Box, Flex } from "@chakra-ui/react";
import { motion } from "motion/react";
import NextLink from "next/link";
import { usePathname } from "next/navigation";
import { Reveal } from "@/components/motion/PageTransition";

const TABS = [
  { href: "/settings", label: "Account" },
  { href: "/settings/workspace", label: "Workspace" },
];

/** iOS segmented control; each segment is a real link so sections keep stable URLs. */
export function SettingsTabs() {
  const pathname = usePathname();
  return (
    <Reveal>
      <Flex
        as="nav"
        aria-label="Settings sections"
        display="inline-flex"
        p="0.5"
        mb="8"
        bg="fill"
        borderRadius="9px"
        gap="0.5"
      >
        {TABS.map((tab) => {
          const active = pathname === tab.href;
          return (
            <Box
              key={tab.href}
              asChild
              position="relative"
              minW="28"
              px="4"
              py="1.5"
              textAlign="center"
              fontSize="sm"
              fontWeight={active ? "semibold" : "medium"}
              color={active ? "text" : "textMuted"}
              borderRadius="7px"
              transition="color {durations.fast}"
              _hover={{ color: "text" }}
              _focusVisible={{ outline: "2px solid", outlineColor: "focusRing" }}
            >
              <NextLink href={tab.href} aria-current={active ? "page" : undefined}>
                {active ? (
                  <Box asChild position="absolute" inset="0" bg="control.thumb" borderRadius="7px" boxShadow="thumb">
                    <motion.span layoutId="settings-segment" />
                  </Box>
                ) : null}
                <Box as="span" position="relative">
                  {tab.label}
                </Box>
              </NextLink>
            </Box>
          );
        })}
      </Flex>
    </Reveal>
  );
}
