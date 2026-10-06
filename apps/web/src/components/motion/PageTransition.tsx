"use client";

import { motion } from "motion/react";
import { usePathname } from "next/navigation";
import { type ReactNode } from "react";
import { entranceInitial } from "./hydration";
import { blurIn, stagger } from "./variants";

/**
 * Orchestrates a route's entrance: every <Reveal> inside (page headers and
 * panels use it) rises out of a light blur, one after another. The first,
 * server-rendered view appears immediately; client navigations animate.
 * Entrance-only, since exit animations fight the App Router's streaming.
 */
export function PageTransition({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <motion.div key={pathname} initial={entranceInitial("hidden")} animate="show" variants={stagger(0.06)}>
      {children}
    </motion.div>
  );
}

/** A section that takes part in the surrounding staggered entrance. */
export function Reveal({ children }: { children: ReactNode }) {
  return <motion.div variants={blurIn}>{children}</motion.div>;
}
