import { defineRecipe, defineSlotRecipe } from "@chakra-ui/react";
import {
  dialogAnatomy,
  menuAnatomy,
  nativeSelectAnatomy,
  switchAnatomy,
  tooltipAnatomy,
} from "@chakra-ui/react/anatomy";
import { pressable } from "./interactions";

/**
 * Partial overrides merged onto Chakra's default recipes (sizes, states and
 * accessibility behaviour are inherited). Only the look and feel changes.
 *
 * Slot recipes must declare the component's full anatomy: when configs are
 * merged, a `slots` array replaces the default one, and any slot missing from
 * it silently loses its base styles (e.g. an unpositioned dialog).
 */

export const buttonRecipe = defineRecipe({
  base: {
    borderRadius: "full",
    fontWeight: "medium",
    letterSpacing: "body",
    ...pressable,
  },
  variants: {
    variant: {
      // Glossy, Aqua-descended primary: gradient body, top highlight, coloured glow.
      solid: {
        color: "colorPalette.contrast",
        bgGradient: "to-b",
        gradientFrom: "colorPalette.glossTop",
        gradientTo: "colorPalette.glossBottom",
        borderWidth: "0.5px",
        borderColor: "colorPalette.edge",
        boxShadow:
          "inset 0 1px 0 rgba(255,255,255,0.38), 0 1px 1.5px rgba(0,0,0,0.14), 0 6px 16px -6px {colors.colorPalette.glow}",
        textShadow: "0 -0.5px 0 rgba(0,0,0,0.12)",
        _hover: { filter: "brightness(1.06) saturate(1.05)" },
        _active: { filter: "brightness(0.95)" },
        _expanded: { filter: "brightness(0.97)" },
      },
      // Glossy neutral "secondary" button.
      outline: {
        color: "text",
        bgGradient: "to-b",
        gradientFrom: "control.top",
        gradientVia: "control.mid",
        gradientTo: "control.bottom",
        borderWidth: "0.5px",
        borderColor: "control.edge",
        boxShadow: "control",
        _hover: { gradientTo: "control.hover" },
        _active: { filter: "brightness(0.97)" },
        _expanded: { gradientTo: "control.hover" },
      },
      ghost: {
        color: "colorPalette.fg",
        bg: "transparent",
        _hover: { bg: "fillSubtle" },
        _active: { bg: "fill" },
        _expanded: { bg: "fill" },
      },
      subtle: {
        color: "colorPalette.fg",
        bg: "colorPalette.subtle",
        _hover: { bg: "colorPalette.muted" },
      },
    },
  },
});

const field = {
  bg: "fillSubtle",
  borderWidth: "1px",
  borderColor: "transparent",
  borderRadius: "control",
  letterSpacing: "body",
  transitionProperty: "background-color, border-color, box-shadow",
  transitionDuration: "moderate",
  _placeholder: { color: "textSubtle" },
  _hover: { bg: "fill" },
  _focusVisible: {
    bg: "surface",
    borderColor: "accent",
    boxShadow: "0 0 0 4px {colors.focusRing}",
    outline: "none",
  },
  _invalid: {
    borderColor: "status.error.solid",
    boxShadow: "0 0 0 4px {colors.status.error.bg}",
  },
} as const;

/** iOS-style filled text fields. */
export const inputRecipe = defineRecipe({
  variants: { variant: { outline: field } },
});

/** Multi-line fields match the filled text fields. */
export const textareaRecipe = defineRecipe({
  variants: { variant: { outline: field } },
});

export const nativeSelectSlotRecipe = defineSlotRecipe({
  slots: nativeSelectAnatomy.keys(),
  variants: { variant: { outline: { field } } },
});

/** macOS-style vibrancy menus with a quiet neutral highlight. */
export const menuSlotRecipe = defineSlotRecipe({
  slots: menuAnatomy.keys(),
  base: {
    content: {
      bg: "glassStrong",
      backdropFilter: "saturate(180%) blur(24px)",
      borderRadius: "12px",
      boxShadow: "elevated",
      p: "1.5",
      _open: { animationName: "menu-in", animationDuration: "moderate", animationTimingFunction: "ios" },
      _closed: { animationName: "menu-out", animationDuration: "fast", animationTimingFunction: "standard" },
    },
    item: {
      borderRadius: "7px",
      px: "2.5",
      py: "1.5",
      gap: "2.5",
      fontSize: "sm",
      letterSpacing: "body",
    },
    itemGroupLabel: {
      fontSize: "xs",
      fontWeight: "semibold",
      color: "textSubtle",
      px: "2.5",
    },
    separator: { bg: "separator", my: "1.5", mx: "2" },
  },
  // Set on the variant: Chakra's default `subtle` variant styles the highlight and would override a base value.
  variants: {
    variant: {
      subtle: { item: { _highlighted: { bg: "fill", color: "text" } } },
    },
  },
});

/** Dialogs present like iOS alerts: frosted card that pops in on the iOS curve. */
export const dialogSlotRecipe = defineSlotRecipe({
  slots: dialogAnatomy.keys(),
  base: {
    backdrop: {
      bg: "overlay",
      backdropFilter: "blur(3px)",
      _open: { animationName: "fade-in", animationDuration: "slow", animationTimingFunction: "ios" },
      _closed: { animationName: "fade-out", animationDuration: "moderate", animationTimingFunction: "ios" },
    },
    content: {
      bg: "glassStrong",
      backdropFilter: "saturate(180%) blur(30px)",
      borderRadius: "sheet",
      boxShadow: "window",
      _open: { animationName: "ios-pop-in", animationDuration: "slow", animationTimingFunction: "ios" },
      _closed: { animationName: "ios-pop-out", animationDuration: "moderate", animationTimingFunction: "ios" },
    },
    title: { fontSize: "lg", fontWeight: "semibold", letterSpacing: "title" },
  },
});

export const badgeRecipe = defineRecipe({
  base: { borderRadius: "full", fontWeight: "semibold", letterSpacing: "body" },
});

export const skeletonRecipe = defineRecipe({
  base: { borderRadius: "control" },
});

/** iOS switch: green track, white knob that glides across on the iOS curve. */
export const switchSlotRecipe = defineSlotRecipe({
  slots: switchAnatomy.keys(),
  base: {
    control: {
      transitionProperty: "background-color, box-shadow",
      transitionDuration: "moderate",
      transitionTimingFunction: "standard",
    },
    thumb: {
      boxShadow: "0 2px 6px rgba(0,0,0,0.2), 0 0 0 0.5px rgba(0,0,0,0.04)",
      transitionDuration: "moderate",
      transitionTimingFunction: "ios",
    },
  },
  variants: {
    variant: {
      solid: {
        control: { bg: "fill", _checked: { bg: "status.success.solid" } },
        thumb: { bg: "white", _checked: { bg: "white" } },
      },
    },
  },
});

/** Small dark tooltip, the same in both appearances. */
export const tooltipSlotRecipe = defineSlotRecipe({
  slots: tooltipAnatomy.keys(),
  base: {
    content: {
      bg: "island.bg",
      color: "island.fg",
      borderRadius: "8px",
      px: "2",
      py: "1",
      fontSize: "xs",
      fontWeight: "medium",
      boxShadow: "island",
      _open: { animationName: "menu-in", animationDuration: "fast", animationTimingFunction: "ios" },
    },
  },
});

/** Keyboard hints: quiet neutral keycaps in both appearances. */
export const kbdRecipe = defineRecipe({
  base: { fontFamily: "body", fontWeight: "medium", borderRadius: "5px", minW: "5", justifyContent: "center" },
  variants: { variant: { plain: { color: "textMuted", bg: "fill" } } },
  defaultVariants: { variant: "plain" },
});
