import { type Transition, type Variants } from "motion/react";
import { durations, easings, springs } from "@/theme/motion";

/**
 * Shared motion language (timing lives in `theme/motion.ts`). Durations stay
 * short so motion never slows work down. Feature code picks a variant from
 * here rather than writing its own transition.
 */
export const spring: Transition = springs.smooth;
export const softSpring: Transition = springs.gentle;

/** Content arrives by rising slightly out of a light blur. */
export const blurIn: Variants = {
  hidden: { opacity: 0, y: 10, filter: "blur(6px)" },
  show: {
    opacity: 1,
    y: 0,
    filter: "blur(0px)",
    transition: { ...springs.gentle, opacity: { duration: durations.moderate }, filter: { duration: durations.slow } },
  },
};

/** Parent that reveals its children one after another. */
export const stagger = (step = 0.035, delay = 0): Variants => ({
  hidden: {},
  show: { transition: { staggerChildren: step, delayChildren: delay } },
});

/** List rows and grid cards. */
export const rowIn: Variants = {
  hidden: { opacity: 0, y: 8, scale: 0.985 },
  show: { opacity: 1, y: 0, scale: 1, transition: springs.smooth },
};

/** Removal: quicker than the entrance, sliding away. */
export const rowExit = { opacity: 0, x: -16, transition: { duration: durations.moderate, ease: easings.standard } };

/** Small content swaps (labels, icons): drop in from above, leave downward. */
export const swap: Variants = {
  hidden: { opacity: 0, y: -6, scale: 0.9, filter: "blur(2px)" },
  show: { opacity: 1, y: 0, scale: 1, filter: "blur(0px)", transition: springs.snappy },
  exit: { opacity: 0, y: 6, scale: 0.9, filter: "blur(2px)", transition: { duration: durations.fast } },
};
