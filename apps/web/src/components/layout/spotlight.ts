import { type PointerEvent } from "react";
import { liftable } from "@/theme/interactions";

/**
 * A soft glow and a lit edge that follow the pointer across a card. Spread
 * `spotlight` into the card's styles (it must be `position: relative`) and
 * pass `trackSpotlight` as its `onPointerMove`. The position is written to CSS
 * variables, so moving the mouse never re-renders React.
 */
export function trackSpotlight(event: PointerEvent<HTMLElement>) {
  const target = event.currentTarget;
  const rect = target.getBoundingClientRect();
  target.style.setProperty("--spot-x", `${event.clientX - rect.left}px`);
  target.style.setProperty("--spot-y", `${event.clientY - rect.top}px`);
}

export const spotlight = {
  "--spot-x": "50%",
  "--spot-y": "0%",
  _before: {
    content: '""',
    position: "absolute",
    inset: "0",
    borderRadius: "inherit",
    pointerEvents: "none",
    background:
      "radial-gradient(420px circle at var(--spot-x) var(--spot-y), var(--chakra-colors-spotlight), transparent 65%)",
    opacity: 0,
    transition: "opacity {durations.moderate} {easings.standard}",
  },
  _after: {
    content: '""',
    position: "absolute",
    inset: "0",
    borderRadius: "inherit",
    padding: "1px",
    pointerEvents: "none",
    background:
      "radial-gradient(220px circle at var(--spot-x) var(--spot-y), color-mix(in srgb, var(--chakra-colors-accent) 55%, transparent), transparent 70%)",
    mask: "linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0)",
    WebkitMask: "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
    WebkitMaskComposite: "xor",
    opacity: 0,
    transition: "opacity {durations.moderate} {easings.standard}",
  },
  _hover: { _before: { opacity: 1 }, _after: { opacity: 1 } },
} as const;

/** A clickable card: lifts on hover and carries the pointer spotlight. */
export const interactiveCard = {
  position: "relative",
  ...liftable,
  ...spotlight,
  _hover: { ...liftable._hover, ...spotlight._hover },
} as const;
