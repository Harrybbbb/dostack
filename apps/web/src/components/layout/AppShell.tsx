import { Box } from "@chakra-ui/react";
import { type ReactNode } from "react";
import { PageTransition } from "@/components/motion/PageTransition";
import { CommandPaletteProvider } from "@/features/command/components/CommandPalette";
import { VoiceProvider } from "@/features/voice/VoiceProvider";
import { AmbientLight } from "./AmbientLight";
import { DesktopIntegration } from "./DesktopIntegration";
import { SIDEBAR_WIDTH, Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <VoiceProvider>
      <CommandPaletteProvider>
        <Box minH="100dvh" position="relative" isolation="isolate">
          <AmbientLight />
          <DesktopIntegration />
          <Box
            asChild
            position="absolute"
            left="4"
            top="-20"
            zIndex="skipLink"
            bg="surface"
            px="3"
            py="2"
            borderRadius="control"
            boxShadow="elevated"
            fontSize="sm"
            _focusVisible={{ top: "3", outline: "2px solid", outlineColor: "focusRing" }}
          >
            <a href="#main">Skip to content</a>
          </Box>
          <Sidebar />
          <Box position="relative" ml={{ base: "0", md: SIDEBAR_WIDTH }} minW="0">
            <Topbar />
            <Box
              as="main"
              id="main"
              maxW="6xl"
              mx="auto"
              px={{ base: "4", md: "10" }}
              pt={{ base: "6", md: "10" }}
              pb={{ base: "12", md: "16" }}
            >
              <PageTransition>{children}</PageTransition>
            </Box>
          </Box>
        </Box>
      </CommandPaletteProvider>
    </VoiceProvider>
  );
}
