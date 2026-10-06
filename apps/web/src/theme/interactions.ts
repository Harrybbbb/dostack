/**
 * Shared hover/press feedback, as Chakra style objects. Spread one into a
 * component instead of hand-writing transitions, so everything responds with
 * the same timing (see `theme/motion.ts`).
 *
 * - `pressable`: controls (buttons, nav rows, menu triggers) shrink a little on press.
 * - `liftable`: cards rise and gain a softer, deeper shadow on hover.
 * - `rowHoverable`: list rows get a quiet fill on hover.
 * - `focusRing`: the one visible keyboard focus treatment.
 */
export const focusRing = {
  _focusVisible: { outline: "2px solid", outlineColor: "focusRing", outlineOffset: "2px" },
} as const;

export const pressable = {
  transitionProperty: "transform, filter, background-color, box-shadow, color, opacity",
  transitionDuration: "fast",
  transitionTimingFunction: "standard",
  _active: { transform: "scale(0.97)" },
  _disabled: { transform: "none" },
} as const;

export const liftable = {
  transitionProperty: "transform, box-shadow, background-color",
  transitionDuration: "moderate",
  transitionTimingFunction: "emphasized",
  _hover: { transform: "translateY(-2px)", boxShadow: "lifted" },
  _active: { transform: "translateY(0) scale(0.99)", transitionDuration: "fast" },
} as const;

export const rowHoverable = {
  transitionProperty: "background-color",
  transitionDuration: "fast",
  transitionTimingFunction: "standard",
  _hover: { bg: "fillSubtle" },
  _active: { bg: "fill" },
} as const;
