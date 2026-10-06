import { Box, Flex } from "@chakra-ui/react";
import { type LucideIcon } from "lucide-react";

type TileSize = 6 | 7 | 8 | 9 | 10;

const ICON_SIZE: Record<TileSize, string> = { 6: "3.5", 7: "4", 8: "4", 9: "4.5", 10: "5" };
const TEXT_SIZE: Record<TileSize, string> = { 6: "2xs", 7: "xs", 8: "xs", 9: "sm", 10: "sm" };

/** The shared look: a quiet bordered square, no fill, no color. */
const tile = {
  flexShrink: 0,
  align: "center",
  justify: "center",
  borderRadius: "28%",
  borderWidth: "1px",
  borderColor: "border.strong",
  bg: "transparent",
  color: "textMuted",
} as const;

/** A line icon inside a thin bordered square. Deliberately monochrome. */
export function IconTile({ icon: Icon, size = 7 }: { icon: LucideIcon; size?: TileSize }) {
  return (
    <Flex boxSize={size} {...tile} aria-hidden>
      <Box asChild boxSize={ICON_SIZE[size]}>
        <Icon strokeWidth={1.75} />
      </Box>
    </Flex>
  );
}

/** The same bordered square showing an initial instead of an icon (workspaces, agents). */
export function MonogramTile({ text, size = 7 }: { text: string; size?: TileSize }) {
  return (
    <Flex
      boxSize={size}
      {...tile}
      color="text"
      fontSize={TEXT_SIZE[size]}
      fontWeight="semibold"
      letterSpacing="title"
      aria-hidden
    >
      {text.trim().slice(0, 1).toUpperCase() || "?"}
    </Flex>
  );
}
