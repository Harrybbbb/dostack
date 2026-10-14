"use client";

import { ChakraProvider } from "@chakra-ui/react";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { type ReactNode, useState } from "react";
import { AdaptiveCursor } from "@/components/cursor/AdaptiveCursor";
import { Toaster } from "@/components/feedback/toaster";
import { HydrationMarker } from "@/components/motion/hydration";
import { ColorModeSync } from "@/components/theme/color-mode";
import { isUnauthenticated } from "@/lib/api/client";
import { system } from "@/theme";
import { springs } from "@/theme/motion";
import { EmotionRegistry } from "./emotion-registry";

/** A session that expired or was revoked surfaces as a 401 from any request: send the user to sign in. */
function redirectToSignIn(error: unknown) {
  if (!isUnauthenticated(error) || typeof window === "undefined") return;
  const { pathname, search } = window.location;
  // The Mac app's notch shows its own "sign in" prompt instead of becoming a sign-in page.
  if (pathname === "/sign-in" || pathname === "/sign-up" || pathname === "/notch") return;
  const next = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full reload drops all cached data of the previous session
  window.location.assign(`/sign-in${next}`);
}

export function Providers({ children }: { children: ReactNode }) {
  // One client per browser session; created lazily so SSR requests never share it.
  const [queryClient] = useState(
    () =>
      new QueryClient({
        queryCache: new QueryCache({ onError: redirectToSignIn }),
        mutationCache: new MutationCache({ onError: redirectToSignIn }),
        defaultOptions: {
          queries: {
            staleTime: 5_000,
            refetchOnWindowFocus: true,
            retry: (count, error) => !isUnauthenticated(error) && count < 2,
          },
        },
      }),
  );
  return (
    <EmotionRegistry>
      <QueryClientProvider client={queryClient}>
        <ChakraProvider value={system}>
          {/* Springs everywhere (theme/motion.ts); honours the OS "reduce motion" setting. */}
          <MotionConfig reducedMotion="user" transition={springs.smooth}>
            {children}
            <Toaster />
            <AdaptiveCursor />
            <ColorModeSync />
            <HydrationMarker />
          </MotionConfig>
        </ChakraProvider>
      </QueryClientProvider>
    </EmotionRegistry>
  );
}
