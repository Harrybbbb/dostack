import { defineKeyframes, defineSemanticTokens, defineTokens } from "@chakra-ui/react";
import { cssDuration, cssEasing, durations, easings } from "./motion";

/**
 * DoStack design foundations, inspired by Apple's platform materials:
 * system colors, grouped backgrounds, hairline separators, glossy controls,
 * translucent "vibrancy" surfaces, and spring-like motion.
 *
 * Raw scales live here. Components use the semantic roles below, never hex.
 * Every semantic role has a light and a dark value (`.dark` on <html>).
 */
export const tokens = defineTokens({
  colors: {
    // Apple system colors (light appearance; dark variants are in the semantic roles)
    system: {
      blue: { value: "#007AFF" },
      green: { value: "#34C759" },
      orange: { value: "#FF9500" },
      red: { value: "#FF3B30" },
      purple: { value: "#AF52DE" },
      pink: { value: "#FF2D55" },
      teal: { value: "#30B0C7" },
      indigo: { value: "#5856D6" },
      yellow: { value: "#FFCC00" },
      gray: { value: "#8E8E93" },
    },
    // Neutral greys modelled on systemGray 1–6 and label colors
    gray: {
      25: { value: "#FBFBFD" },
      50: { value: "#F5F5F7" },
      100: { value: "#F2F2F7" },
      150: { value: "#EBEBF0" },
      200: { value: "#E5E5EA" },
      300: { value: "#D1D1D6" },
      400: { value: "#C7C7CC" },
      500: { value: "#AEAEB2" },
      600: { value: "#8E8E93" },
      700: { value: "#636366" },
      800: { value: "#48484A" },
      900: { value: "#1D1D1F" },
      950: { value: "#000000" },
    },
    // Dark-appearance greys: elevated system backgrounds
    ink: {
      0: { value: "#09090B" },
      1: { value: "#121214" },
      2: { value: "#18181B" },
      3: { value: "#1F1F23" },
      4: { value: "#2A2A2F" },
      5: { value: "#3A3A40" },
    },
    blue: {
      50: { value: "#EEF5FF" },
      100: { value: "#DCEBFF" },
      200: { value: "#B5D5FF" },
      300: { value: "#7DB7FF" },
      400: { value: "#3E97FF" },
      500: { value: "#007AFF" },
      600: { value: "#006AE0" },
      700: { value: "#0058BA" },
      800: { value: "#004494" },
      900: { value: "#003170" },
      950: { value: "#001E45" },
    },
  },
  fonts: {
    heading: { value: "var(--font-sans), -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif" },
    body: { value: "var(--font-sans), -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif" },
    mono: { value: "var(--font-mono), 'SF Mono', ui-monospace, Menlo, monospace" },
  },
  letterSpacings: {
    // Apple-style optical tracking: large type tightens, small type stays neutral
    display: { value: "-0.035em" },
    title: { value: "-0.022em" },
    body: { value: "-0.011em" },
  },
  radii: {
    control: { value: "10px" },
    panel: { value: "18px" },
    sheet: { value: "24px" },
    squircle: { value: "28%" },
  },
  durations: {
    fast: { value: cssDuration(durations.fast) },
    moderate: { value: cssDuration(durations.moderate) },
    slow: { value: cssDuration(durations.slow) },
  },
  easings: {
    standard: { value: cssEasing(easings.standard) },
    ios: { value: cssEasing(easings.ios) },
    emphasized: { value: cssEasing(easings.emphasized) },
  },
});

/** Shorthand for a role with a light and a dark value. */
const role = (light: string, dark: string) => ({ value: { base: light, _dark: dark } });

export const semanticTokens = defineSemanticTokens({
  colors: {
    canvas: role("{colors.gray.50}", "{colors.ink.0}"),
    surface: role("#FFFFFF", "{colors.ink.2}"),
    surfaceSubtle: role("{colors.gray.100}", "{colors.ink.1}"),
    surfaceElevated: role("#FFFFFF", "{colors.ink.3}"),
    /** Translucent "material" for bars, menus, sheets (pair with backdropFilter). */
    glass: role("rgba(250, 250, 252, 0.72)", "rgba(14, 14, 16, 0.72)"),
    glassStrong: role("rgba(255, 255, 255, 0.86)", "rgba(30, 30, 34, 0.84)"),
    /** iOS tertiarySystemFill: input wells, segmented control tracks. */
    fill: role("rgba(118, 118, 128, 0.12)", "rgba(118, 118, 128, 0.24)"),
    fillSubtle: role("rgba(118, 118, 128, 0.08)", "rgba(118, 118, 128, 0.16)"),
    text: role("{colors.gray.900}", "#F5F5F7"),
    textMuted: role("{colors.gray.700}", "#AEAEB2"),
    textSubtle: role("{colors.gray.600}", "#8E8E93"),
    separator: role("rgba(60, 60, 67, 0.14)", "rgba(255, 255, 255, 0.08)"),
    border: {
      DEFAULT: role("rgba(0, 0, 0, 0.08)", "rgba(255, 255, 255, 0.08)"),
      strong: role("rgba(0, 0, 0, 0.16)", "rgba(255, 255, 255, 0.16)"),
    },
    /** Top-edge highlight that gives surfaces a lit, glassy rim. */
    rim: role("rgba(255, 255, 255, 0.9)", "rgba(255, 255, 255, 0.07)"),
    accent: {
      DEFAULT: role("{colors.blue.500}", "#0A84FF"),
      hover: role("{colors.blue.600}", "#3395FF"),
      subtle: role("{colors.blue.50}", "rgba(10, 132, 255, 0.16)"),
    },
    focusRing: role("rgba(0, 122, 255, 0.45)", "rgba(10, 132, 255, 0.6)"),
    selection: role("{colors.blue.200}", "rgba(10, 132, 255, 0.45)"),
    /** Scrim behind dialogs and drawers. */
    overlay: role("rgba(0, 0, 0, 0.22)", "rgba(0, 0, 0, 0.55)"),

    // Sidebar: a translucent material, like a macOS source list.
    rail: {
      bg: role("rgba(246, 246, 248, 0.78)", "rgba(16, 16, 18, 0.76)"),
      fg: role("{colors.gray.900}", "#F5F5F7"),
      fgMuted: role("{colors.gray.700}", "#AEAEB2"),
      hover: role("rgba(0, 0, 0, 0.045)", "rgba(255, 255, 255, 0.05)"),
      active: role("#FFFFFF", "rgba(255, 255, 255, 0.1)"),
      border: role("rgba(0, 0, 0, 0.07)", "rgba(255, 255, 255, 0.07)"),
    },

    // Glossy neutral control (outline button, segmented thumb)
    control: {
      top: role("#FFFFFF", "#3A3A40"),
      mid: role("#F6F6F8", "#313136"),
      bottom: role("#ECECF0", "#29292D"),
      hover: role("#E4E4E9", "#34343A"),
      edge: role("rgba(0, 0, 0, 0.18)", "rgba(255, 255, 255, 0.12)"),
      thumb: role("#FFFFFF", "#5A5A60"),
    },

    // Toasts: the "Dynamic Island" stays dark in both appearances.
    island: {
      bg: role("#0B0B0C", "#1C1C1F"),
      fg: role("#FFFFFF", "#FFFFFF"),
      fgMuted: role("rgba(255, 255, 255, 0.65)", "rgba(255, 255, 255, 0.6)"),
      edge: role("rgba(255, 255, 255, 0.08)", "rgba(255, 255, 255, 0.12)"),
      /** Controls inside the island (the voice stop button). */
      fill: role("rgba(255, 255, 255, 0.14)", "rgba(255, 255, 255, 0.14)"),
      fillHover: role("rgba(255, 255, 255, 0.24)", "rgba(255, 255, 255, 0.24)"),
    },

    // The Mac app's voice notch: pure black in both appearances, so it merges with the hardware notch.
    notch: {
      bg: role("#000000", "#000000"),
      fg: role("#FFFFFF", "#FFFFFF"),
      fgMuted: role("rgba(255, 255, 255, 0.62)", "rgba(255, 255, 255, 0.62)"),
      fgSubtle: role("rgba(255, 255, 255, 0.4)", "rgba(255, 255, 255, 0.4)"),
      fill: role("rgba(255, 255, 255, 0.12)", "rgba(255, 255, 255, 0.12)"),
      fillHover: role("rgba(255, 255, 255, 0.2)", "rgba(255, 255, 255, 0.2)"),
    },

    // Window chrome on the auth screens
    chrome: {
      top: role("#FAFAFB", "#2A2A2F"),
      bottom: role("#EFEFF2", "#232327"),
      dot: role("rgba(0, 0, 0, 0.085)", "rgba(255, 255, 255, 0.07)"),
    },

    avatar: {
      top: role("#A8AEBB", "#7A808D"),
      bottom: role("#858A96", "#5A5F6B"),
    },

    // Soft color washes behind the app content
    ambient: {
      a: role("rgba(0, 122, 255, 0.09)", "rgba(10, 132, 255, 0.16)"),
      b: role("rgba(175, 82, 222, 0.07)", "rgba(191, 90, 242, 0.12)"),
      c: role("rgba(48, 176, 199, 0.06)", "rgba(100, 210, 255, 0.07)"),
    },

    /** Pointer-following glow on interactive cards. */
    spotlight: role("rgba(0, 122, 255, 0.07)", "rgba(120, 170, 255, 0.09)"),

    // The adaptive pointer
    cursor: {
      fill: role("rgba(40, 40, 48, 0.32)", "rgba(235, 235, 245, 0.42)"),
      highlight: role("rgba(40, 40, 48, 0.09)", "rgba(235, 235, 245, 0.12)"),
      dot: role("rgba(20, 20, 24, 0.9)", "rgba(255, 255, 255, 0.92)"),
    },

    // Status roles. Always paired with a label, never color alone.
    status: {
      success: {
        fg: role("#1F7A3A", "#4CD964"),
        bg: role("rgba(52, 199, 89, 0.14)", "rgba(48, 209, 88, 0.16)"),
        solid: role("{colors.system.green}", "#30D158"),
      },
      warning: {
        fg: role("#9A5B00", "#FFB340"),
        bg: role("rgba(255, 149, 0, 0.15)", "rgba(255, 159, 10, 0.16)"),
        solid: role("{colors.system.orange}", "#FF9F0A"),
      },
      error: {
        fg: role("#C4271E", "#FF6961"),
        bg: role("rgba(255, 59, 48, 0.12)", "rgba(255, 69, 58, 0.16)"),
        solid: role("{colors.system.red}", "#FF453A"),
      },
      info: {
        fg: role("#0058BA", "#64B5FF"),
        bg: role("rgba(0, 122, 255, 0.12)", "rgba(10, 132, 255, 0.18)"),
        solid: role("{colors.system.blue}", "#0A84FF"),
      },
      pending: {
        fg: role("#48484A", "#C7C7CC"),
        bg: role("rgba(118, 118, 128, 0.14)", "rgba(142, 142, 147, 0.2)"),
        solid: role("{colors.system.gray}", "#98989D"),
      },
    },

    // Chakra colorPalette contract for the accent, plus gloss stops for buttons.
    brand: {
      solid: role("{colors.blue.500}", "#0A84FF"),
      contrast: { value: "#FFFFFF" },
      fg: role("{colors.blue.600}", "#4DA3FF"),
      muted: role("{colors.blue.100}", "rgba(10, 132, 255, 0.26)"),
      subtle: role("{colors.blue.50}", "rgba(10, 132, 255, 0.14)"),
      emphasized: role("{colors.blue.200}", "rgba(10, 132, 255, 0.34)"),
      focusRing: role("{colors.blue.500}", "#0A84FF"),
      glossTop: role("#47A3FF", "#3D9BFF"),
      glossBottom: role("#0067DB", "#0A6CE8"),
      edge: role("rgba(0, 52, 140, 0.55)", "rgba(120, 180, 255, 0.35)"),
      glow: role("rgba(0, 122, 255, 0.35)", "rgba(10, 132, 255, 0.45)"),
    },
    red: {
      glossTop: role("#FF6B62", "#FF6B62"),
      glossBottom: role("#E0261C", "#E5332A"),
      edge: role("rgba(130, 20, 14, 0.55)", "rgba(255, 140, 130, 0.35)"),
      glow: role("rgba(255, 59, 48, 0.3)", "rgba(255, 69, 58, 0.4)"),
    },
  },
  shadows: {
    // Cards: barely-there lift plus a hairline edge, like iOS grouped lists.
    // In dark mode, depth comes from a lit rim instead of a drop shadow.
    panel: role(
      "0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.04), 0 4px 16px -8px rgba(0, 0, 0, 0.06)",
      "0 0 0 0.5px rgba(255, 255, 255, 0.07), inset 0 0.5px 0 rgba(255, 255, 255, 0.06), 0 1px 2px rgba(0, 0, 0, 0.5)",
    ),
    lifted: role(
      "0 0 0 0.5px rgba(0, 0, 0, 0.07), 0 2px 4px rgba(0, 0, 0, 0.04), 0 14px 32px -12px rgba(0, 0, 0, 0.16)",
      "0 0 0 0.5px rgba(255, 255, 255, 0.11), inset 0 0.5px 0 rgba(255, 255, 255, 0.08), 0 16px 36px -12px rgba(0, 0, 0, 0.7)",
    ),
    elevated: role(
      "0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 10px 30px -6px rgba(0, 0, 0, 0.16), 0 2px 6px rgba(0, 0, 0, 0.05)",
      "0 0 0 0.5px rgba(255, 255, 255, 0.1), inset 0 0.5px 0 rgba(255, 255, 255, 0.07), 0 12px 32px -6px rgba(0, 0, 0, 0.7)",
    ),
    window: role(
      "0 0 0 0.5px rgba(0, 0, 0, 0.12), 0 24px 60px -12px rgba(0, 0, 0, 0.22), 0 8px 20px -8px rgba(0, 0, 0, 0.1)",
      "0 0 0 0.5px rgba(255, 255, 255, 0.12), inset 0 0.5px 0 rgba(255, 255, 255, 0.08), 0 28px 70px -12px rgba(0, 0, 0, 0.8)",
    ),
    pill: role(
      "0 1px 2px rgba(0, 0, 0, 0.06), 0 0 0 0.5px rgba(0, 0, 0, 0.06)",
      "inset 0 0.5px 0 rgba(255, 255, 255, 0.08), 0 1px 2px rgba(0, 0, 0, 0.4)",
    ),
    /** The sliding thumb of segmented controls. */
    thumb: role(
      "0 3px 8px rgba(0, 0, 0, 0.12), 0 0.5px 1px rgba(0, 0, 0, 0.08), 0 0 0 0.5px rgba(0, 0, 0, 0.04)",
      "0 3px 8px rgba(0, 0, 0, 0.4), inset 0 0.5px 0 rgba(255, 255, 255, 0.12)",
    ),
    control: role(
      "inset 0 1px 0 rgba(255,255,255,0.9), 0 1px 1.5px rgba(0,0,0,0.08), 0 4px 10px -6px rgba(0,0,0,0.18)",
      "inset 0 0.5px 0 rgba(255,255,255,0.14), 0 1px 1.5px rgba(0,0,0,0.4), 0 4px 10px -6px rgba(0,0,0,0.6)",
    ),
    island: role(
      "0 12px 32px -8px rgba(0,0,0,0.45), 0 0 0 0.5px rgba(255,255,255,0.08)",
      "0 12px 32px -8px rgba(0,0,0,0.8), 0 0 0 0.5px rgba(255,255,255,0.12)",
    ),
    /** Under the notch only (its top edge meets the screen's). */
    notch: role("0 14px 32px -12px rgba(0,0,0,0.55)", "0 14px 32px -12px rgba(0,0,0,0.75)"),
  },
});

export const keyframes = defineKeyframes({
  "ios-pop-in": {
    from: { opacity: "0", transform: "scale(1.06)" },
    to: { opacity: "1", transform: "scale(1)" },
  },
  "ios-pop-out": {
    from: { opacity: "1", transform: "scale(1)" },
    to: { opacity: "0", transform: "scale(0.96)" },
  },
  "menu-in": {
    from: { opacity: "0", transform: "scale(0.96) translateY(-4px)" },
    to: { opacity: "1", transform: "scale(1) translateY(0)" },
  },
  "menu-out": {
    from: { opacity: "1", transform: "scale(1)" },
    to: { opacity: "0", transform: "scale(0.97)" },
  },
  "window-in": {
    from: { opacity: "0", transform: "translateY(24px) scale(0.97)", filter: "blur(8px)" },
    to: { opacity: "1", transform: "translateY(0) scale(1)", filter: "blur(0)" },
  },
  "rise-in": {
    from: { opacity: "0", transform: "translateY(10px) scale(0.94)" },
    to: { opacity: "1", transform: "translateY(0) scale(1)" },
  },
  "island-in": {
    from: { opacity: "0", transform: "translateY(-12px) scale(0.86)", filter: "blur(4px)" },
    to: { opacity: "1", transform: "translateY(0) scale(1)", filter: "blur(0)" },
  },
  "draw-stroke": {
    from: { strokeDashoffset: "1" },
    to: { strokeDashoffset: "0" },
  },
  "fade-in": {
    from: { opacity: "0" },
    to: { opacity: "1" },
  },
  "fade-out": {
    from: { opacity: "1" },
    to: { opacity: "0" },
  },
  "ambient-drift": {
    "0%": { transform: "translate3d(0, 0, 0) scale(1)" },
    "50%": { transform: "translate3d(2%, -1.5%, 0) scale(1.04)" },
    "100%": { transform: "translate3d(0, 0, 0) scale(1)" },
  },
});
