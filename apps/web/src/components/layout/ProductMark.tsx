import { Box, HStack, Text } from "@chakra-ui/react";

const SIZES = {
  sm: { glyph: "6", text: "lg", gap: "2" },
  lg: { glyph: "10", text: "3xl", gap: "3" },
} as const;

/**
 * DoStack mark: a check on top of a short stack — the top task is done.
 * Monochrome, drawn in the current text color, so it is black on light and
 * white on dark. On hover the check quietly redraws itself.
 */
export function DoStackGlyph({ boxSize = "6" }: { boxSize?: string }) {
  return (
    <Box asChild boxSize={boxSize} flexShrink={0} color="text">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden>
        <g stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
          <Box
            asChild
            css={{ strokeDasharray: 1, strokeDashoffset: 0 }}
            _groupHover={{ animation: "draw-stroke 520ms {easings.emphasized}" }}
          >
            <path d="M4.5 7 7.6 10 13.8 3.8" pathLength={1} />
          </Box>
          <path d="M4.5 14.6h15" />
          <path d="M4.5 20h9" />
        </g>
      </svg>
    </Box>
  );
}

/** Glyph plus the lowercase "dostack" wordmark. */
export function ProductMark({ showName = true, size = "sm" }: { showName?: boolean; size?: keyof typeof SIZES }) {
  const s = SIZES[size];
  return (
    <HStack gap={s.gap} className="group" color="text">
      <DoStackGlyph boxSize={s.glyph} />
      {showName ? (
        <Text fontSize={s.text} fontWeight="semibold" letterSpacing="-0.04em" lineHeight="1">
          dostack
        </Text>
      ) : null}
    </HStack>
  );
}
