# ADR 0007: Dark mode, one motion system, and an adaptive pointer

- Status: accepted (extends ADR 0003)
- Date: 2026-10-02

## Context

The product owner found the UI "average": tidy but flat, light-only, and
motion limited to entrance fades. They asked for a cleaner, more interactive
interface, light and dark modes, smooth animations done one consistent way,
and a custom cursor. ADR 0003's Apple-inspired language stays; this ADR adds
depth, interactivity and the second appearance.

## Decisions

- **Appearance.** Every semantic token has a light and a dark value
  (`role(light, dark)` in `theme/tokens.ts`); Chakra's `_dark` condition keys
  off a `dark` class on `<html>`. Dark mode is Apple's elevated-greys model:
  near-black canvas (`ink.0`), raised surfaces (`ink.2/3`), lit rims instead
  of drop shadows, and the dark system colors for status and accent.
  - Preference is `system | light | dark` in `localStorage` (`agentos.theme`),
    default `system`. No `next-themes`: an inline script in `<head>`
    (`components/theme/theme-script.ts`, allowed by our CSP) sets the class
    before first paint; `ColorModeSync` follows OS changes and other tabs.
  - Switching from a control spreads the new theme as a circle from that
    control (View Transitions API). Without it, or under reduced motion, the
    swap is instant with transitions suppressed (`html.theme-switching`).
  - Controls: toolbar toggle, user menu (System/Light/Dark), Settings →
    Appearance (preview tiles), and ⌘K.
- **One motion system.** `theme/motion.ts` is the single source of timing:
  `durations`, `easings` (`standard`, `ios`, `emphasized`) and `springs`
  (`snappy` for press/cursor, `smooth` for shared-layout highlights, `gentle`
  for entrances, `pop` as the only overshooting spring, for celebratory
  moments). Theme tokens are generated from it, so CSS and JS agree.
  - CSS transitions for hover/press state, via the presets in
    `theme/interactions.ts` (`pressable`, `liftable`, `rowHoverable`,
    `focusRing`). Feature code spreads a preset instead of writing its own.
  - `motion` springs for anything that moves or resizes (highlights, layout,
    the pointer) and for entrances/exits, via `components/motion/variants.ts`
    (`blurIn`, `rowIn`, `rowExit`, `swap`, `stagger`).
  - The ADR 0003 rules still hold: SSR content never starts hidden, reduced
    motion is honoured (`MotionConfig reducedMotion="user"` plus the global
    CSS clamp).
- **Interactive surfaces.** Clickable cards use `interactiveCard` +
  `trackSpotlight` (`components/layout/spotlight.ts`): a lift, a
  pointer-following glow and a lit edge, driven by CSS variables (no React
  re-render on mouse move). Interactive list rows use
  `GroupedRow interactive` + `RowChevron`. Empty states share `EmptyState`.
- **Adaptive pointer** (`components/cursor`). iPadOS-style: a soft circle
  with a precise center dot that trails the mouse, morphs into the highlight
  of small controls (leaning toward the pointer), swells over large targets
  (cards, rows), and hands over to the system I-beam in text fields.
  - Always on: it is part of the product, not a setting (product owner's
    call). It runs wherever there is a fine pointer; touch screens have no
    pointer to draw. Under reduced motion it still adapts but lands
    immediately instead of trailing. The native cursor is hidden only while
    the component is mounted (`html.custom-cursor`).
  - Driven by motion values; mouse movement never re-renders React.
  - Targeting rules are pure (`targets.ts`, unit-tested). Feature code can
    opt in with `data-cursor="target"` or out with `data-cursor="native"`.
- **⌘K command palette** (`features/command`): pages, agents (live search),
  actions (new agent, run an agent, approvals, add members, GitHub) and appearance.
  Combobox/listbox semantics with arrow-key navigation and a sliding highlight.
- **Shell.** Ambient color washes behind the content tint the glass sidebar
  and toolbar. The toolbar is clear at the top and becomes frosted glass once
  content scrolls under it. The nav shows a live pending-approvals badge.

## Consequences

- No new dependencies. A custom pointer is a taste call the product owner
  made deliberately; it has no off switch, so its targeting rules must stay
  conservative (text fields always get the system I-beam).
- New UI must use semantic tokens with both values; raw hex stays limited to
  brand art (product mark, icon tiles), which reads well on both canvases.
- Screenshots from a hidden browser tab can show animations mid-flight
  (`requestAnimationFrame` is paused); verify state via the DOM when in doubt.

## Amendment (2026-10-02): monochrome icons and mark

The product owner found the colored, solid icon squircles (ADR 0003) and the
gradient logo too loud. Navigation now uses bare line icons; `IconTile` and
`MonogramTile` are thin bordered squares with no fill or color; the logo is a
monochrome check over two stacked lines with a lowercase "dostack" wordmark.
Color is reserved for status and the accent.
