"use client";

import { Box, Flex, Menu, Portal, Skeleton, Text } from "@chakra-ui/react";
import { ChevronUp, LogOut, Monitor, Moon, Settings, Sun } from "lucide-react";
import { useRouter } from "next/navigation";
import { Avatar } from "@/components/data-display/Avatar";
import { toaster } from "@/components/feedback/toaster";
import {
  setThemePreference,
  THEME_PREFERENCES,
  type ThemePreference,
  useColorMode,
} from "@/components/theme/color-mode";
import { focusRing, pressable } from "@/theme/interactions";
import { signOut } from "@/lib/auth/api";
import { useMe } from "../api/queries";

const APPEARANCE: Record<ThemePreference, { label: string; icon: typeof Sun }> = {
  system: { label: "System", icon: Monitor },
  light: { label: "Light", icon: Sun },
  dark: { label: "Dark", icon: Moon },
};

export function UserMenu() {
  const router = useRouter();
  const me = useMe();
  const { preference } = useColorMode();

  async function onSignOut() {
    try {
      await signOut();
      // Full navigation clears all cached queries for this user.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full reload drops all cached data of the previous session
      window.location.assign("/sign-in");
    } catch {
      toaster.error({ title: "Couldn't sign out", description: "Check your connection and try again." });
    }
  }

  if (!me.data) return <Skeleton h="12" borderRadius="12px" />;

  return (
    <Menu.Root
      positioning={{ placement: "top-start", sameWidth: true, gutter: 6 }}
      onSelect={({ value }) => {
        if (value === "settings") router.push("/settings");
        else if (value === "sign-out") void onSignOut();
      }}
    >
      <Menu.Trigger asChild>
        <Flex
          as="button"
          w="full"
          align="center"
          gap="2.5"
          p="2"
          borderRadius="12px"
          textAlign="left"
          {...pressable}
          _hover={{ bg: "rail.hover" }}
          _active={{ transform: "scale(0.98)" }}
          _expanded={{ bg: "rail.hover" }}
          {...focusRing}
          aria-label={`Account menu for ${me.data.displayName}`}
        >
          <Avatar name={me.data.displayName} />
          <Box minW="0" flex="1">
            <Text fontSize="sm" fontWeight="semibold" truncate>
              {me.data.displayName}
            </Text>
            <Text fontSize="xs" color="textSubtle" truncate>
              {me.data.email}
            </Text>
          </Box>
          <Box asChild boxSize="4" color="textSubtle">
            <ChevronUp aria-hidden />
          </Box>
        </Flex>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content>
            <Menu.Item value="settings">
              <Box asChild boxSize="4">
                <Settings aria-hidden />
              </Box>
              Settings
            </Menu.Item>
            <Menu.Separator />
            <Menu.RadioItemGroup
              value={preference}
              onValueChange={({ value }) => setThemePreference(value as ThemePreference)}
            >
              <Menu.ItemGroupLabel>Appearance</Menu.ItemGroupLabel>
              {THEME_PREFERENCES.map((value) => {
                const option = APPEARANCE[value];
                return (
                  <Menu.RadioItem key={value} value={value}>
                    <Box asChild boxSize="4">
                      <option.icon aria-hidden />
                    </Box>
                    <Box flex="1">{option.label}</Box>
                    <Menu.ItemIndicator />
                  </Menu.RadioItem>
                );
              })}
            </Menu.RadioItemGroup>
            <Menu.Separator />
            <Menu.Item value="sign-out">
              <Box asChild boxSize="4">
                <LogOut aria-hidden />
              </Box>
              Sign out
            </Menu.Item>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}
