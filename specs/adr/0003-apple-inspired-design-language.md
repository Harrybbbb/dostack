# ADR 0003: Apple-inspired design language

- Status: accepted (supersedes the "dark rail / violet" direction in spec §10A)
- Date: 2026-10-01

## Context

The product owner found the first UI too generic and asked for an
iOS-inspired interface with smooth, enjoyable motion, using heyclicky.com as
a reference for feel (not something to copy). The reference uses Inter with
tight tracking, an Apple-grey canvas (#F5F5F5), glossy gradient pill buttons
with hairline borders and soft drop shadows, and blur-in reveals.

## Decisions

- **Materials.** Grey grouped canvas (`#F5F5F7`); white inset-grouped cards
  with hairline separators inset past leading icons; translucent "vibrancy"
  surfaces (sidebar, toolbar, menus, dialogs) using `backdrop-filter`.
- **Color.** Apple system colors. Accent is system blue (`#007AFF`). Status
  roles use system green/orange/red/gray tints. Navigation uses iOS
  Settings-style glossy icon squircles, one color per destination.
  Workspaces get stable monogram tiles colored by a hash of their id.
- **Type.** Inter (`--font-sans`) with optical tracking tokens
  (`display` -0.035em, `title` -0.022em, `body` -0.011em). Large titles
  are 36px bold. Mono stays Geist Mono.
- **Controls.** Glossy pill buttons (gradient, inner highlight, colored
  glow, 0.97 press scale); filled iOS text fields with a 4px focus halo; a
  segmented control for settings sections; iOS-style alerts for
  confirmations; a "Dynamic Island" black pill for toasts.
- **Motion** (`motion` library + CSS keyframes, all in `src/theme` and
  `src/components/motion`):
  - Springs by default (`MotionConfig`), which honor the OS reduce-motion
    setting. Theme CSS also zeroes durations under `prefers-reduced-motion`.
  - A shared-layout highlight slides between nav items and segments.
  - Sections rise out of a light blur in a stagger; list rows cascade in and
    slide out on removal.
  - **Server-rendered content is never hidden waiting for JavaScript.** The
    first view renders final; only navigations and later-arriving data
    animate (`entranceInitial` / `HydrationMarker`). Pre-hydration
    entrances (auth window) use CSS keyframes.
- **Auth screens** are a Mac window on a dot-grid desk, with decorative
  iMessage bubbles on wide screens (`aria-hidden`).

## Consequences

- `motion` (client-only) is a new dependency, justified by
  shared-layout and spring animations CSS can't express.
- Dark mode is not implemented. Tokens are semantic, so it can be added
  later by giving them `_dark` values.
- Chakra slot-recipe overrides must declare the full anatomy (see
  `theme/recipes.ts`). A partial `slots` array silently drops styles.
