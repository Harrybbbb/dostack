"use client";

import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import NextLink from "next/link";
import { usePathname } from "next/navigation";
import { useId } from "react";
import { swap } from "@/components/motion/variants";
import { useApprovals } from "@/features/runs/api/queries";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { focusRing, pressable } from "@/theme/interactions";
import { springs } from "@/theme/motion";
import { isActive, NAV_ITEMS } from "./nav";

const rowStyles = {
  position: "relative",
  display: "flex",
  alignItems: "center",
  gap: "2.5",
  px: "2",
  h: "9",
  borderRadius: "control",
  fontSize: "sm",
  fontWeight: "medium",
  letterSpacing: "body",
} as const;

/** Count of approvals waiting in the current workspace; hidden at zero. */
function PendingApprovalsBadge() {
  const { current } = useCurrentWorkspace();
  const approvals = useApprovals(current?.id, "PENDING", { refetchInterval: 15_000 });
  const count = approvals.data?.items.length ?? 0;
  const label = approvals.data?.nextCursor || count > 99 ? "99+" : String(count);
  return (
    <AnimatePresence initial={false}>
      {count > 0 ? (
        <Box
          asChild
          position="relative"
          minW="5"
          h="5"
          px="1.5"
          display="inline-flex"
          alignItems="center"
          justifyContent="center"
          borderRadius="full"
          bg="fill"
          color="text"
          fontSize="2xs"
          fontWeight="bold"
          fontVariantNumeric="tabular-nums"
          aria-label={`${label} waiting`}
          overflow="hidden"
        >
          <motion.span
            initial={{ scale: 0.4, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.4, opacity: 0 }}
            transition={springs.pop}
          >
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span key={label} variants={swap} initial="hidden" animate="show" exit="exit">
                {label}
              </motion.span>
            </AnimatePresence>
          </motion.span>
        </Box>
      ) : null}
    </AnimatePresence>
  );
}

export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  // Scope the sliding highlight per instance (desktop rail vs. mobile drawer).
  const groupId = useId();

  return (
    <LayoutGroup id={groupId}>
      <Stack as="ul" gap="0.5" listStyleType="none">
        {NAV_ITEMS.map((item) => {
          if (item.comingIn) {
            return (
              <Box as="li" key={item.href}>
                <Box
                  {...rowStyles}
                  color="rail.fgMuted"
                  cursor="default"
                  aria-disabled="true"
                  title={`Available in ${item.comingIn}`}
                >
                  <Box asChild boxSize="4" opacity={0.5}>
                    <item.icon strokeWidth={1.75} aria-hidden />
                  </Box>
                  <Text as="span" flex="1" opacity={0.6}>
                    {item.label}
                  </Text>
                  <Text
                    as="span"
                    fontSize="2xs"
                    fontWeight="semibold"
                    color="textSubtle"
                    bg="fillSubtle"
                    px="1.5"
                    py="0.5"
                    borderRadius="full"
                  >
                    Soon
                  </Text>
                </Box>
              </Box>
            );
          }
          const active = isActive(item, pathname);
          return (
            <Box as="li" key={item.href}>
              <Box
                asChild
                {...rowStyles}
                {...pressable}
                className="group"
                color="rail.fg"
                _hover={{ bg: active ? undefined : "rail.hover" }}
                _active={{ transform: "scale(0.98)" }}
                {...focusRing}
              >
                <NextLink href={item.href} aria-current={active ? "page" : undefined} onClick={onNavigate}>
                  {active ? (
                    <Box asChild position="absolute" inset="0" borderRadius="control" bg="rail.active" boxShadow="pill">
                      <motion.span layoutId="nav-highlight" transition={springs.smooth} />
                    </Box>
                  ) : null}
                  <Flex position="relative" align="center" gap="2.5" flex="1" minW="0">
                    <Box
                      asChild
                      boxSize="4"
                      flexShrink={0}
                      color={active ? "text" : "textSubtle"}
                      transition="color {durations.fast}, transform {durations.moderate} {easings.emphasized}"
                      _groupHover={{ color: "text", transform: "translateX(1px)" }}
                    >
                      <item.icon strokeWidth={active ? 2 : 1.75} aria-hidden />
                    </Box>
                    <Text as="span" flex="1" truncate fontWeight={active ? "semibold" : "medium"}>
                      {item.label}
                    </Text>
                    {item.badge === "pendingApprovals" ? <PendingApprovalsBadge /> : null}
                  </Flex>
                </NextLink>
              </Box>
            </Box>
          );
        })}
      </Stack>
    </LayoutGroup>
  );
}
