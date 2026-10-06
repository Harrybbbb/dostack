"use client";

import { Box, Drawer, Flex, IconButton, Kbd, Portal, Text } from "@chakra-ui/react";
import { Menu, Search, X } from "lucide-react";
import { AnimatePresence, motion, useMotionValueEvent, useScroll } from "motion/react";
import { usePathname } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { swap } from "@/components/motion/variants";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { shortcutLabel } from "@/features/command/commands";
import { useCommandPalette } from "@/features/command/components/CommandPalette";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { focusRing, pressable } from "@/theme/interactions";
import { isActive, NAV_ITEMS } from "./nav";
import { ProductMark } from "./ProductMark";
import { SIDEBAR_WIDTH, SidebarContent } from "./Sidebar";

const noopSubscribe = () => () => {};

/** Opens ⌘K. A search field on wide screens, an icon on phones. */
function SearchTrigger() {
  const { open } = useCommandPalette();
  const shortcut = useSyncExternalStore(
    noopSubscribe,
    () => shortcutLabel(navigator.platform),
    () => "⌘K",
  );
  return (
    <>
      <Flex
        as="button"
        onClick={open}
        display={{ base: "none", md: "flex" }}
        align="center"
        gap="2"
        h="8"
        w={{ md: "52", lg: "64" }}
        pl="3"
        pr="1.5"
        borderRadius="full"
        bg="fillSubtle"
        color="textSubtle"
        fontSize="sm"
        {...pressable}
        _active={{ transform: "scale(0.98)" }}
        _hover={{ bg: "fill", color: "textMuted" }}
        {...focusRing}
        aria-label="Search and run commands"
        aria-keyshortcuts="Meta+K Control+K"
      >
        <Box asChild boxSize="4">
          <Search aria-hidden />
        </Box>
        <Text as="span" flex="1" textAlign="left">
          Search…
        </Text>
        <Kbd size="sm" bg="surface" boxShadow="pill">
          {shortcut}
        </Kbd>
      </Flex>
      <IconButton
        aria-label="Search and run commands"
        variant="ghost"
        size="sm"
        borderRadius="full"
        color="textMuted"
        display={{ base: "inline-flex", md: "none" }}
        onClick={open}
      >
        <Search />
      </IconButton>
    </>
  );
}

/** Toolbar: clear at the top of the page, frosted glass once content scrolls under it. */
export function Topbar() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const { scrollY } = useScroll();
  useMotionValueEvent(scrollY, "change", (y) => setScrolled(y > 4));
  const current = NAV_ITEMS.find((item) => isActive(item, pathname));
  const { current: workspace } = useCurrentWorkspace();

  return (
    <Flex
      as="header"
      position="sticky"
      top="0"
      zIndex="sticky"
      h="14"
      align="center"
      gap="2"
      px={{ base: "3", md: "8" }}
      bg={scrolled ? "glass" : "transparent"}
      backdropFilter={scrolled ? "saturate(180%) blur(20px)" : "none"}
      borderBottomWidth="0.5px"
      borderColor={scrolled ? "border" : "transparent"}
      transition="background-color {durations.moderate} {easings.standard}, border-color {durations.moderate} {easings.standard}"
      data-scrolled={scrolled || undefined}
    >
      <Drawer.Root open={open} onOpenChange={(e) => setOpen(e.open)} placement="start">
        <Drawer.Trigger asChild>
          <IconButton
            aria-label="Open navigation"
            variant="ghost"
            size="sm"
            borderRadius="full"
            color="textMuted"
            display={{ base: "inline-flex", md: "none" }}
          >
            <Menu />
          </IconButton>
        </Drawer.Trigger>
        <Portal>
          <Drawer.Backdrop bg="overlay" backdropFilter="blur(2px)" />
          <Drawer.Positioner>
            <Drawer.Content w={SIDEBAR_WIDTH} maxW="85vw" bg="glassStrong" backdropFilter="saturate(180%) blur(30px)">
              <Drawer.CloseTrigger asChild position="absolute" top="3" right="3" zIndex="1">
                <IconButton
                  aria-label="Close navigation"
                  variant="ghost"
                  size="sm"
                  borderRadius="full"
                  color="textMuted"
                >
                  <X />
                </IconButton>
              </Drawer.CloseTrigger>
              <SidebarContent onNavigate={() => setOpen(false)} />
            </Drawer.Content>
          </Drawer.Positioner>
        </Portal>
      </Drawer.Root>

      <Box display={{ base: "block", md: "none" }}>
        <ProductMark showName={false} />
      </Box>

      <Flex as="nav" aria-label="Breadcrumb" align="center" gap="1.5" fontSize="sm" minW="0" flex="1" ml="1">
        <Text color="textSubtle" display={{ base: "none", md: "block" }} truncate maxW="48">
          {workspace?.name ?? "DoStack"}
        </Text>
        <Text color="textSubtle" aria-hidden display={{ base: "none", md: "block" }}>
          ›
        </Text>
        <AnimatePresence mode="popLayout" initial={false}>
          <Text asChild key={current?.label ?? "DoStack"} fontWeight="semibold" aria-current="page" truncate>
            <motion.span variants={swap} initial="hidden" animate="show" exit="exit">
              {current?.label ?? "DoStack"}
            </motion.span>
          </Text>
        </AnimatePresence>
      </Flex>

      <SearchTrigger />
      <ThemeToggle />
    </Flex>
  );
}
