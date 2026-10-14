# DoStack for Mac

The Mac app (ADR 0017): DoStack in a native window, plus the **voice notch**. **Hold ⌃⌥⌘D** anywhere, say
what to do ("Desktop agent, open Notes", or just "what's on my calendar tomorrow"), let go, and watch it
happen at the top of the screen. A quick tap keeps it listening hands-free until the next press. It's an Electron shell around the web app, so a DoStack server must be reachable.

## Run it from source

```bash
pnpm dev                                   # the web app, API and worker (repo root)
pnpm --filter @agentos/desktop start       # builds and opens the app against http://localhost:3000
```

`DOSTACK_APP_URL=https://dostack.example.com pnpm --filter @agentos/desktop start` opens another server. A
development copy keeps its sign-in in `~/Library/Application Support/DoStack Dev`, apart from an installed one.

Start it from a Terminal where `pnpm dev` is already running. If the server goes away (a restart), the app
reconnects by itself when it's back.

## Build the .dmg

```bash
DOSTACK_APP_URL=https://dostack.example.com pnpm --filter @agentos/desktop dist:mac
```

Writes `release/DoStack-<version>-arm64.dmg` and `-x64.dmg` (plus `.zip`s). `dist:mac:arm64` builds only the
Apple silicon `.dmg`, faster. People can change the server later (DoStack › Change Server…).

**Signing.** Without a Developer ID the app is signed ad hoc: it runs, but macOS blocks the first open of a
downloaded copy (System Settings › Privacy & Security › Open Anyway). To ship it, sign and notarize:

```bash
export CSC_NAME="Developer ID Application: Your Company (TEAMID)"   # or CSC_LINK + CSC_KEY_PASSWORD
export APPLE_ID=you@example.com APPLE_APP_SPECIFIC_PASSWORD=xxxx-xxxx-xxxx-xxxx APPLE_TEAM_ID=TEAMID
pnpm --filter @agentos/desktop dist:mac
```

## Checks

```bash
pnpm --filter @agentos/desktop typecheck && pnpm --filter @agentos/desktop lint && pnpm --filter @agentos/desktop test
pnpm --filter @agentos/desktop test:e2e    # the real app + `pnpm dev` + a synthesized voice; screenshots in test-results/
```

The end-to-end test signs in with `DEV_TEST_EMAIL`/`DEV_TEST_PASSWORD` from `.env`, says "What is the
capital of France?" through a fake microphone, and checks the notch follows the run to "Done".

## Layout

- `src/main/`: the main process: windows (`main-window.ts`, `notch-window.ts`), notch placement
  (`notch-geometry.ts`, `mac-screens.ts`), menus, IPC (every message checked), security rules, settings.
- `src/preload/`: the bridge pages get (`window.dostackDesktop` on DoStack's origin only).
- `static/`: the connect screen and the menu bar icon, served from `dostack-app://local/`.
- The notch itself is the web page `/notch` (`apps/web/src/features/voice/notch`).
- `native/hotkey.swift`: the voice shortcut with presses and releases (Carbon, no extra permissions), built by
  `scripts/build-native.mjs` (needs the Xcode command line tools; without them the shortcut only taps).
- `scripts/make-icons.mjs` redraws `build/icon.icns`, the menu bar icon and the `.dmg` background from the logo.
