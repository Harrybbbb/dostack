"use client";

import { Box, Toaster as ChakraToaster, createToaster, HStack, Portal, Spinner, Stack, Toast } from "@chakra-ui/react";
import { CircleAlert, CircleCheck, Info } from "lucide-react";

/**
 * App-wide toasts, presented like the Dynamic Island: a black pill that
 * drops in from the top centre. Only show success after the API confirms.
 */
export const toaster = createToaster({ placement: "top", pauseOnPageIdle: true, max: 3, gap: 8, offsets: "14px" });

const ICONS = {
  success: { icon: CircleCheck, color: "status.success.solid" },
  error: { icon: CircleAlert, color: "status.error.solid" },
  warning: { icon: CircleAlert, color: "status.warning.solid" },
  info: { icon: Info, color: "status.info.solid" },
} as const;

export function Toaster() {
  return (
    <Portal>
      <ChakraToaster toaster={toaster} insetInline={{ mdDown: "4" }}>
        {(toast) => {
          const visual = ICONS[(toast.type as keyof typeof ICONS) ?? "info"] ?? ICONS.info;
          return (
            <Toast.Root
              width={{ base: "full", md: "auto" }}
              minW={{ md: "xs" }}
              maxW="md"
              bg="island.bg"
              color="island.fg"
              borderRadius="full"
              px="4"
              py="2.5"
              boxShadow="island"
              css={{ "&[data-state=open]": { animation: "island-in 420ms {easings.ios}" } }}
            >
              <HStack gap="3" align="center" w="full">
                {toast.type === "loading" ? (
                  <Spinner size="sm" color="island.fg" />
                ) : (
                  <Box asChild boxSize="5" flexShrink={0} color={visual.color}>
                    <visual.icon strokeWidth={2.25} aria-hidden />
                  </Box>
                )}
                <Stack gap="0" flex="1" minW="0">
                  {toast.title ? (
                    <Toast.Title fontSize="sm" fontWeight="semibold" color="island.fg">
                      {toast.title}
                    </Toast.Title>
                  ) : null}
                  {toast.description ? (
                    <Toast.Description fontSize="xs" color="island.fgMuted">
                      {toast.description}
                    </Toast.Description>
                  ) : null}
                </Stack>
                {toast.closable ? <Toast.CloseTrigger color="island.fg" /> : null}
              </HStack>
            </Toast.Root>
          );
        }}
      </ChakraToaster>
    </Portal>
  );
}
