import { createSystem, defaultConfig, defineConfig } from "@chakra-ui/react";
import {
  badgeRecipe,
  buttonRecipe,
  dialogSlotRecipe,
  inputRecipe,
  kbdRecipe,
  textareaRecipe,
  menuSlotRecipe,
  nativeSelectSlotRecipe,
  skeletonRecipe,
  switchSlotRecipe,
  tooltipSlotRecipe,
} from "./recipes";
import { keyframes, semanticTokens, tokens } from "./tokens";

const config = defineConfig({
  globalCss: {
    html: { colorPalette: "brand" },
    body: {
      bg: "canvas",
      color: "text",
      fontFamily: "body",
      lineHeight: "1.47",
      letterSpacing: "body",
      fontFeatureSettings: "'cv11', 'ss01', 'ss03'",
    },
    "h1, h2, h3": { letterSpacing: "title" },
    "::selection": { bg: "selection" },
    "*:focus-visible": { outlineColor: "focusRing" },
    "*, *::before, *::after": {
      _motionReduce: {
        animationDuration: "0.01ms !important",
        animationIterationCount: "1 !important",
        transitionDuration: "0.01ms !important",
      },
    },
  },
  theme: {
    tokens,
    semanticTokens,
    keyframes,
    recipes: {
      button: buttonRecipe,
      input: inputRecipe,
      textarea: textareaRecipe,
      badge: badgeRecipe,
      skeleton: skeletonRecipe,
      kbd: kbdRecipe,
    },
    slotRecipes: {
      menu: menuSlotRecipe,
      dialog: dialogSlotRecipe,
      nativeSelect: nativeSelectSlotRecipe,
      switch: switchSlotRecipe,
      tooltip: tooltipSlotRecipe,
    },
  },
});

export const system = createSystem(defaultConfig, config);
