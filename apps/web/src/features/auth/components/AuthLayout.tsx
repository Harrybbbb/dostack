"use client";

import { Box, Flex, Heading, HStack, Text } from "@chakra-ui/react";
import { motion } from "motion/react";
import { type ReactNode } from "react";
import { AmbientLight } from "@/components/layout/AmbientLight";
import { ProductMark } from "@/components/layout/ProductMark";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { springs } from "@/theme/motion";

function TrafficLights() {
  return (
    <HStack gap="2" aria-hidden>
      {["#FF5F57", "#FEBC2E", "#28C840"].map((color) => (
        <Box
          key={color}
          boxSize="3"
          borderRadius="full"
          style={{ background: color }}
          boxShadow="inset 0 0 0 0.5px rgba(0,0,0,0.12)"
        />
      ))}
    </HStack>
  );
}

/** iMessage-style bubble used as ambient decoration on wide screens. */
function Bubble({ text, side, delay }: { text: string; side: "left" | "right"; delay: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.8, y: 10 }}
      animate={{ opacity: 1, scale: 1, y: [0, -6, 0] }}
      transition={{
        opacity: { delay, duration: 0.3 },
        scale: { ...springs.pop, delay },
        y: { delay: delay + 0.4, duration: 5, repeat: Infinity, ease: "easeInOut" },
      }}
      style={{ transformOrigin: side === "left" ? "bottom left" : "bottom right" }}
    >
      <Box
        px="3.5"
        py="2"
        fontSize="sm"
        fontWeight="medium"
        borderRadius="18px"
        borderBottomLeftRadius={side === "left" ? "4px" : "18px"}
        borderBottomRightRadius={side === "right" ? "4px" : "18px"}
        color={side === "right" ? "white" : "text"}
        style={{
          backgroundImage:
            side === "right"
              ? "linear-gradient(180deg, #3E97FF, #0A6CFF)"
              : "linear-gradient(180deg, var(--chakra-colors-control-top), var(--chakra-colors-control-bottom))",
        }}
        boxShadow="lifted"
        whiteSpace="nowrap"
      >
        {text}
      </Box>
    </motion.div>
  );
}

/** Signed-out and approval screens: a Mac window floating on a dot-grid desk. */
export function AuthLayout({
  title,
  description,
  children,
  footer,
  windowTitle = "DoStack",
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  windowTitle?: string;
}) {
  return (
    <Flex
      as="main"
      position="relative"
      minH="100dvh"
      direction="column"
      align="center"
      justify="center"
      px="4"
      py="12"
      bg="canvas"
      overflow="hidden"
      isolation="isolate"
      style={{
        backgroundImage: "radial-gradient(var(--chakra-colors-chrome-dot) 1px, transparent 1.2px)",
        backgroundSize: "22px 22px",
      }}
    >
      <AmbientLight />
      {/* DoStack for Mac: the window has no title bar, so the top strip drags it. */}
      <Box
        aria-hidden
        display="none"
        position="absolute"
        top="0"
        insetX="0"
        h="14"
        css={{ "html[data-desktop='mac'] &": { display: "block", WebkitAppRegion: "drag", appRegion: "drag" } }}
      />
      <Box position="absolute" top="4" right="4" zIndex="1" css={{ WebkitAppRegion: "no-drag", appRegion: "no-drag" }}>
        <ThemeToggle />
      </Box>
      <Box position="absolute" top="18%" left="calc(50% - 360px)" display={{ base: "none", lg: "block" }} aria-hidden>
        <Bubble text="hey dostack, fix the flaky tests" side="right" delay={0.6} />
      </Box>
      <Box
        position="absolute"
        bottom="20%"
        left="calc(50% + 230px)"
        display={{ base: "none", lg: "block" }}
        aria-hidden
      >
        <Bubble text="on it. 3 tasks queued ✓" side="left" delay={1.1} />
      </Box>

      {/* CSS (not JS) entrances: they play on server-rendered HTML before hydration. */}
      <Box mb="5" animation="rise-in 520ms {easings.ios} both">
        <ProductMark size="lg" />
      </Box>

      <Box w="full" maxW="400px" position="relative" animation="window-in 640ms {easings.ios} 60ms both">
        <Box
          bg="glassStrong"
          backdropFilter="saturate(180%) blur(30px)"
          borderRadius="14px"
          boxShadow="window"
          overflow="hidden"
        >
          {/* The drawn window chrome; the Mac app already has real traffic lights, so it's hidden there. */}
          <Flex
            align="center"
            h="9"
            px="3.5"
            css={{ "html[data-desktop='mac'] &": { display: "none" } }}
            borderBottomWidth="0.5px"
            borderColor="separator"
            bgGradient="to-b"
            gradientFrom="chrome.top"
            gradientTo="chrome.bottom"
          >
            <TrafficLights />
            <Text flex="1" textAlign="center" fontSize="xs" fontWeight="semibold" color="textSubtle" mr="12">
              {windowTitle}
            </Text>
          </Flex>
          <Box px={{ base: "5", sm: "7" }} pt="7" pb="7">
            <Heading as="h1" fontSize="2xl" fontWeight="bold" letterSpacing="display">
              {title}
            </Heading>
            {description ? (
              <Text mt="1.5" fontSize="sm" color="textMuted">
                {description}
              </Text>
            ) : null}
            <Box mt="6">{children}</Box>
          </Box>
        </Box>
      </Box>
      {footer ? (
        <Text mt="5" fontSize="sm" color="textMuted">
          {footer}
        </Text>
      ) : null}
    </Flex>
  );
}
