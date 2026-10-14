/**
 * One motion language for CSS (theme tokens, recipes) and JS (`motion`
 * springs and variants). Change timing here and both sides follow.
 *
 * - Hover and press feedback: CSS transitions, `fast`, on `standard`.
 * - Things that move or resize (highlights, layout, the cursor): springs.
 * - Entrances: `gentle` spring with a short opacity fade; exits are faster
 *   than entrances.
 */
export const durations = {
  /** Hover, press, color changes. */
  fast: 0.14,
  /** Menus, popovers, small state swaps. */
  moderate: 0.22,
  /** Sheets, dialogs, page sections. */
  slow: 0.36,
} as const;

export const easings = {
  /** Material-style standard curve for state feedback. */
  standard: [0.2, 0, 0, 1],
  /** The curve iOS uses for sheets and alerts. */
  ios: [0.32, 0.72, 0, 1],
  /** Fast out, long settle. For things that should land softly. */
  emphasized: [0.16, 1, 0.3, 1],
} as const;

export const springs = {
  /** Press feedback, toggles, the cursor's hover morph. */
  snappy: { type: "spring", stiffness: 520, damping: 34, mass: 0.7 },
  /** Shared-layout highlights (nav, segmented controls), list reflow. */
  smooth: { type: "spring", stiffness: 380, damping: 34, mass: 0.9 },
  /** Entrances. */
  gentle: { type: "spring", stiffness: 240, damping: 30, mass: 1 },
  /** Celebratory pops (a check mark landing, a code appearing). Overshoots visibly. */
  pop: { type: "spring", stiffness: 460, damping: 20, mass: 0.8 },
  /** The Mac app's voice notch growing out of the hardware notch and back: a barely-there settle. */
  morph: { type: "spring", stiffness: 380, damping: 30, mass: 0.85 },
} as const;

export const cssEasing = (curve: readonly number[]) => `cubic-bezier(${curve.join(", ")})`;
export const cssDuration = (seconds: number) => `${Math.round(seconds * 1000)}ms`;
