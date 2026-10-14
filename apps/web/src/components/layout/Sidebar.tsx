import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { UserMenu } from "@/features/account/components/UserMenu";
import { WorkspaceSwitcher } from "@/features/workspaces/components/WorkspaceSwitcher";
import { ProductMark } from "./ProductMark";
import { SidebarNav } from "./SidebarNav";

export const SIDEBAR_WIDTH = "248px";

export function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Flex direction="column" h="full" color="rail.fg" px="3" pt="4" pb="3">
      <Box px="2" pb="5">
        <ProductMark />
      </Box>
      <Box pb="4">
        <WorkspaceSwitcher />
      </Box>
      <Text
        px="2"
        pb="1.5"
        fontSize="2xs"
        fontWeight="semibold"
        color="textSubtle"
        textTransform="uppercase"
        letterSpacing="0.08em"
      >
        Navigate
      </Text>
      <Box as="nav" aria-label="Primary" flex="1" overflowY="auto">
        <SidebarNav onNavigate={onNavigate} />
      </Box>
      <Stack pt="3" borderTopWidth="0.5px" borderColor="rail.border">
        <UserMenu />
      </Stack>
    </Flex>
  );
}

/** In DoStack for Mac the window's traffic lights sit at the sidebar's top, over the toolbar's row. */
const DESKTOP_TITLE_BAR = "40px";

/** Translucent source-list sidebar, like a macOS window's. */
export function Sidebar() {
  return (
    <Box
      as="aside"
      display={{ base: "none", md: "block" }}
      position="fixed"
      insetY="0"
      left="0"
      w={SIDEBAR_WIDTH}
      zIndex="docked"
      bg="rail.bg"
      backdropFilter="saturate(180%) blur(24px)"
      borderRightWidth="0.5px"
      borderColor="rail.border"
      css={{ "html[data-desktop='mac'] &": { paddingTop: DESKTOP_TITLE_BAR } }}
    >
      {/* The title bar's strip: drags the window, like the toolbar beside it. */}
      <Box
        aria-hidden
        display="none"
        position="absolute"
        top="0"
        insetX="0"
        h="14"
        css={{ "html[data-desktop='mac'] &": { display: "block", WebkitAppRegion: "drag", appRegion: "drag" } }}
      />
      <SidebarContent />
    </Box>
  );
}
