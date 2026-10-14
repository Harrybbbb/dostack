"use client";

import { Box } from "@chakra-ui/react";
import { motion, useMotionValue, useSpring } from "motion/react";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useMediaQuery } from "@/lib/preferences";
import { springs } from "@/theme/motion";
import { classifyTarget, highlightFor, isStretchedLink, resolveRadius } from "./targets";

type Mode = "hidden" | "free" | "hover" | "morph";

const SIZE = { free: 20, hover: 36 } as const;
/** Position tracks the mouse tightly; size and shape settle with the shared snappy spring. */
const FOLLOW = { stiffness: 900, damping: 55, mass: 0.35 };
/** Under reduced motion the pointer still adapts, but lands immediately instead of trailing. */
const IMMEDIATE = { stiffness: 4000, damping: 200, mass: 0.1 };

/**
 * An iPadOS-style adaptive pointer. A soft circle trails the mouse with a
 * precise dot at its center; over buttons and other small controls it morphs
 * into their highlight and leans toward the pointer; over larger targets
 * (cards, rows) it swells. Text fields keep the system I-beam.
 *
 * Always on wherever there is a mouse or trackpad (it is part of the product,
 * not a setting); touch screens have no pointer to draw. Everything is driven
 * by motion values, so moving the mouse never re-renders React.
 */
export function AdaptiveCursor() {
  const finePointer = useMediaQuery("(hover: hover) and (pointer: fine)");
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  // The Mac app's notch floats over other apps: it keeps the system's pointer.
  const notch = usePathname() === "/notch";
  if (!finePointer || notch) return null;
  return <Pointer reducedMotion={reducedMotion} />;
}

function Pointer({ reducedMotion }: { reducedMotion: boolean }) {
  const [mode, setMode] = useState<Mode>("hidden");
  const [pressed, setPressed] = useState(false);
  const modeRef = useRef<Mode>("hidden");

  const follow = reducedMotion ? IMMEDIATE : FOLLOW;
  const shape = reducedMotion ? IMMEDIATE : springs.snappy;
  const x = useSpring(0, follow);
  const y = useSpring(0, follow);
  const width = useSpring(SIZE.free, shape);
  const height = useSpring(SIZE.free, shape);
  const radius = useSpring(SIZE.free / 2, shape);
  const dotX = useMotionValue(0);
  const dotY = useMotionValue(0);

  useEffect(() => {
    const root = document.documentElement;
    const pointer = { x: 0, y: 0, seen: false };
    let radiusCache: { element: Element; value: number; stretched: boolean } | null = null;

    const setModeIfChanged = (next: Mode) => {
      if (modeRef.current === next) return;
      modeRef.current = next;
      setMode(next);
    };

    const circle = (size: number) => {
      x.set(pointer.x - size / 2);
      y.set(pointer.y - size / 2);
      width.set(size);
      height.set(size);
      radius.set(size / 2);
    };

    const update = (target: EventTarget | null) => {
      dotX.set(pointer.x);
      dotY.set(pointer.y);
      const hit = classifyTarget(target);
      if (hit.kind === "native") {
        // Keep tracking while hidden so it reappears in place.
        circle(SIZE.free);
        return setModeIfChanged("hidden");
      }
      if (hit.kind === "free") {
        circle(SIZE.free);
        return setModeIfChanged("free");
      }
      const rect = hit.element.getBoundingClientRect();
      if (radiusCache?.element !== hit.element) {
        const style = window.getComputedStyle(hit.element);
        radiusCache = {
          element: hit.element,
          value: resolveRadius(style.borderTopLeftRadius, rect.width, rect.height),
          stretched: isStretchedLink(window.getComputedStyle(hit.element, "::after")),
        };
      }
      const box = radiusCache.stretched ? null : highlightFor(rect, radiusCache.value, pointer);
      if (!box) {
        circle(SIZE.hover);
        return setModeIfChanged("hover");
      }
      x.set(box.x);
      y.set(box.y);
      width.set(box.width);
      height.set(box.height);
      radius.set(box.radius);
      setModeIfChanged("morph");
    };

    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return setModeIfChanged("hidden");
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      if (!pointer.seen) {
        // Appear where the mouse is instead of flying in from the corner.
        pointer.seen = true;
        x.jump(pointer.x - SIZE.free / 2);
        y.jump(pointer.y - SIZE.free / 2);
      }
      update(event.target);
    };

    // Content can scroll (or a menu can open) under a still mouse: re-check what's there.
    const recheck = () => {
      if (!pointer.seen || modeRef.current === "hidden") return;
      update(document.elementFromPoint(pointer.x, pointer.y));
    };
    const onDown = (event: PointerEvent) => event.pointerType === "mouse" && setPressed(true);
    const onUp = () => setPressed(false);
    const onLeave = () => {
      pointer.seen = false;
      setPressed(false);
      setModeIfChanged("hidden");
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { passive: true });
    window.addEventListener("pointerup", onUp, { passive: true });
    window.addEventListener("scroll", recheck, { passive: true, capture: true });
    window.addEventListener("blur", onLeave);
    root.addEventListener("mouseleave", onLeave);
    root.classList.add("custom-cursor");
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("scroll", recheck, { capture: true });
      window.removeEventListener("blur", onLeave);
      root.removeEventListener("mouseleave", onLeave);
      root.classList.remove("custom-cursor");
    };
  }, [x, y, width, height, radius, dotX, dotY]);

  const visible = mode !== "hidden";
  const scale = pressed ? (mode === "morph" ? 0.96 : 0.82) : 1;

  return (
    <Box position="fixed" inset="0" pointerEvents="none" zIndex="2147483647" aria-hidden data-cursor-layer>
      <Box
        asChild
        position="absolute"
        top="0"
        left="0"
        bg={mode === "free" ? "cursor.fill" : "cursor.highlight"}
        transition="background-color {durations.moderate} {easings.standard}"
        willChange="transform, width, height"
        data-mode={mode}
      >
        <motion.div
          style={{ x, y, width, height, borderRadius: radius }}
          animate={{ opacity: visible ? 1 : 0, scale }}
          transition={{ opacity: { duration: 0.15 }, scale: springs.snappy }}
          initial={false}
        />
      </Box>
      <Box asChild position="absolute" top="-2px" left="-2px" boxSize="4px" borderRadius="full" bg="cursor.dot">
        <motion.div
          style={{ x: dotX, y: dotY }}
          animate={{ opacity: mode === "free" || mode === "hover" ? 1 : 0, scale: pressed ? 0.6 : 1 }}
          transition={{ duration: 0.12 }}
          initial={false}
        />
      </Box>
    </Box>
  );
}
