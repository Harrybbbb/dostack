import { Box } from "@chakra-ui/react";

/**
 * Soft color washes fixed behind the content. They tint the translucent
 * sidebar and toolbar, and drift very slowly (stopped under reduced motion).
 * Sits at z-index -1, so its parent must be `isolation: isolate`.
 */
export function AmbientLight() {
  return (
    <Box position="fixed" inset="0" zIndex="-1" pointerEvents="none" overflow="hidden" aria-hidden>
      <Box
        position="absolute"
        inset="-20%"
        animation="ambient-drift 40s ease-in-out infinite"
        style={{
          backgroundImage: [
            "radial-gradient(40% 35% at 18% 8%, var(--chakra-colors-ambient-a), transparent 70%)",
            "radial-gradient(35% 30% at 85% 4%, var(--chakra-colors-ambient-b), transparent 70%)",
            "radial-gradient(45% 40% at 60% 95%, var(--chakra-colors-ambient-c), transparent 70%)",
          ].join(", "),
        }}
      />
    </Box>
  );
}
