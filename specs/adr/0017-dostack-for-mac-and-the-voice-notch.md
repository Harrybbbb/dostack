# ADR 0017: DoStack for Mac and the voice notch

- Status: accepted
- Date: 2026-10-11

## Context

DoStack runs in the browser, and the voice shortcut outside it needs the CLI (`dostack hotkey`, ADR 0016). The
product owner wants a proper Mac app people download as a `.dmg`, with voice in the Mac's notch: press the
shortcut anywhere, talk, and watch the agent work at the top of the screen. Windows comes later.

## Decisions

### An Electron app that shows the web app

- `apps/desktop` is an Electron app. Its window loads the DoStack web app from the server (like Slack or
  Linear); nothing of DoStack's server side ships in it, and the web app stays the one UI. The server address
  is set at build time (`DOSTACK_APP_URL`, default `http://localhost:3000`) and can be changed in the app
  ("DoStack › Change Server…", or the connect screen when the server can't be reached). Plain http is
  accepted only for this Mac (`localhost`, `127.x`, `*.localhost`).
- Main process and preload are bundled with esbuild (the contracts from source, so the preload carries no
  zod); the packaged app has no `node_modules`. Electron is pinned (44.4.5).
- A Mac window: hidden title bar with the traffic lights over the sidebar (the web app sees
  `DoStackDesktop/<version>` in the user agent and its `<head>` script marks `<html data-desktop="mac">` before
  the first paint, so the sidebar makes room and the toolbar drags the window), close hides, a remembered
  frame, native menus (Go › sections with ⌘1–5, Settings ⌘,), a right-click menu with spelling, a menu bar
  icon (Talk to an Agent, Open at Login), one instance, and the window chrome follows the person's
  light/dark choice. The drawn "Mac window" on the sign-in screens is hidden inside the app.
- Security (Electron's checklist): context isolation, sandboxed renderers, no Node in pages, fuses (no
  run-as-node, no inspect flags, no `NODE_OPTIONS`, asar-only with integrity checks, encrypted cookies), only
  DoStack's origin may use the microphone (audio only) and the clipboard, no new windows or webviews, links to
  other sites open in the browser. Google's sign-in pages stay in the window (Calendar/Gmail setup needs this
  window's session, ADR 0013). The app's own pages are served from `dostack-app://local/` (not `file://`).
- The preload exposes `window.dostackDesktop` only on DoStack's origin (`DostackDesktopBridge`, contracts
  `desktop-bridge.ts`); the main process checks every message's sender and validates it (contracts
  `desktop.ts`). Sessions persist: cookies are flushed after navigations and before quitting.

### The voice notch

- A transparent, non-activating panel (`type: "panel"`, never focused) above the menu bar on the display the
  pointer is on, centered on the hardware notch. macOS reports the notch exactly
  (`NSScreen.auxiliaryTopLeftArea`/`auxiliaryTopRightArea`, read once through JavaScript for Automation, no
  permission); displays without one get a notch drawn from the menu bar. Clicks pass through everywhere
  except the notch itself.
- The panel loads the web page `/notch` (outside the app shell, open to signed-out visitors so it can ask
  them to sign in). It reuses the web app's voice stack unchanged (`VoiceController`, phrase batching,
  addressing agents by name, jev picking, steering, follow-ups, "yes"/"no" for approvals); `NotchController`
  adds what the CLI launcher does (ADR 0016): follow the run live (SSE, with a quiet check every 5 s), the
  same timeouts (12 s of silence, 6 s for a follow-up, 3 minutes per press), and stepping aside afterwards.
- The notch grows out of the hardware notch (one `morph` spring), shows who's listening and how it's going
  beside the camera, what was heard or done below, and buttons: Approve/Reject (not for resume requests,
  which need the app), Open (the run in DoStack's window), Stop. While a run works quietly it shrinks to a
  slim strip; hovering expands it. Pure black in both appearances, SF Pro, color only for status.
- ⌃⌥⌘D is a global shortcut (Electron uses the same Carbon hot keys as the CLI: no Accessibility
  permission). If another app holds it (`dostack hotkey`), the app says so once and the menu bar icon still
  works. Inside DoStack's window, ⌘K "Talk to an agent" opens the notch instead of the in-page island.
- Microphone: the app asks macOS on the first press (`NSMicrophoneUsageDescription`, the
  `audio-input` entitlement); when it's refused, the notch says so and opens System Settings. The panel's
  audio may start without a click (`autoplayPolicy`), or Chromium keeps the recorder suspended.

### Packaging

- `pnpm --filter @agentos/desktop dist:mac` builds `.dmg` and `.zip` for Apple silicon and Intel
  (electron-builder). With a Developer ID (`CSC_LINK`/`CSC_NAME`) it signs with the hardened runtime and
  notarizes when Apple credentials are set; without one it signs ad hoc, which runs but makes macOS ask people
  to allow the app in System Settings. Shipping to people needs the Developer ID path.
- Icons are drawn from the logo by `scripts/make-icons.mjs` (monochrome: a white mark on a near-black tile).

### Amendment (2026-10-11): one flow while the notch is open

The first version listened like the CLI launcher: the microphone went off after 12 s of silence, and every
pause long enough to end a sentence started a new run once the previous one had finished. In practice that
split one thought into several runs ("Do one thing. Open notes for me." … "And write an essay about" became
two runs, and "Okay. Okay." a third). The product owner's call: while the notch is open it always listens, and
everything said is one flow.

- The notch listens until the shortcut is pressed again (or Stop); no silence timeout. When the speech
  service ends a session (its 15-minute limit, a dropped connection) it reconnects on its own, at most three
  times a minute. While nothing new is happening it shrinks to the slim strip, still showing the level meter.
- The first request starts a run; everything after goes to that run: it steers it while it works, and
  **continues it** once it has finished. Only "stop" or naming another agent starts a new run. New runs
  otherwise come from typing (or a new press of the shortcut).
- Continuing is new in the API: `POST …/runs/:id/messages` with `continue: true` moves a SUCCEEDED or FAILED
  run back to QUEUED (finishedAt and summary cleared, a `run.status` event "Continued by a person."); the
  worker skips planning, turns the message into a follow-up step that sees the earlier results, and finishes
  the run again (keeping its first start time). Cancelled and timed-out runs never move again. Without
  `continue`, finished runs still answer 409 (the CLI and the in-app voice are unchanged).
- After a continuation the notch shows the newest step's answer, not the run's recap of every step. The run
  page reconnects its live view when a finished run starts again.
- Fillers made only of filler words ("Okay. Okay.", "uh, hello?") are ignored (contracts and CLI alike).

### Amendment (2026-10-11): agents can see the computer's files; approvals in the notch; no planning stage

- DESKTOP gains `list_folder`, `find_files` (by name, extension, or Git repositories) and `read_file` (text
  only; keys, certificates and password files refused), all `read`: they run at once, inside the home folder
  (the home folder itself may be looked at), never hidden folders, `~/Library`, `~/AppData` or
  `node_modules`. Deleting is `move_to_trash` (Mac): `outward`, never `ownerCanTrust`, the approval lists every
  item (`items`), Finder moves them to the Trash (recoverable), and a top-level folder (`~/Desktop` itself) is
  refused even when approved. Windows gets the read tools; its Trash comes with the Windows app. All four
  exist in the worker and the Python runner (`RUNNER_TOOLS`). Agents are told to look rather than say they
  can't see files, and to pick the obvious folder instead of asking.
- The notch checks for approvals from any of the person's runs (every 5 s, asked within the last 10 minutes,
  "action" approvals only) while it isn't busy, and shows them with Approve / Reject / Open, microphone off.
  Each approval comes up once.
- Runs go straight from QUEUED to RUNNING. Choosing the agent and approach (one jev request, ~0.5 s) is part
  of running; the planner runs only for requests that need several capabilities, and the run page shows
  steps only when there are several. PLANNING remains for runs from before.

### Amendment (2026-10-12): hold to talk, and a speech gate (Silero VAD)

Always-listening let TV dialogue and nearby conversations become requests. A voice-activity detector alone
can't fix that (it tells speech from silence, not whose speech it is), so the product owner chose
**hold-to-talk** as the safeguard, with a speech gate on top:

- **Hold ⌃⌥⌘D to talk**: the microphone is on only while the shortcut is down, and what was said is sent when
  it's let go. A tap (under 350 ms) still opens hands-free listening, ended by the next press. A hold while the
  answer still shows continues the same run (one flow); once the notch folds away (10 s), the next request
  is a new run.
- Electron's `globalShortcut` reports presses only, so `native/hotkey.swift` (built for arm64 + x86_64 by
  `scripts/build-native.mjs`, shipped in Resources) registers the shortcut with Carbon
  (`RegisterEventHotKey`, exclusive: no Accessibility or Input Monitoring permission) and prints
  `down`/`up`. If it can't run, the app falls back to the tap-only `globalShortcut`; if another app holds the
  shortcut, it says so once.
- **Speech gate**: Silero VAD v5 (MIT, `public/voice/vad`, run by ONNX Runtime Web's WebAssembly backend in the
  notch page) scores each 100 ms of audio; only speech reaches the speech service, with 400 ms before it
  (so the first syllable isn't clipped) and 900 ms after (so the service hears the pause that ends the
  phrase). Two thresholds (0.5 to open, 0.35 to stay open), from Silero's recommendations; calibrate with real
  rooms before tightening. A scoring or loading failure sends everything (as before), never drops speech.
  While the gate is closed the page sends `{ type: "keepalive" }` so the server doesn't end the session as
  idle. Measured: 8 s of loud fan noise sent nothing; 13 s of listening sent 29 of 130 chunks.
- No Picovoice: Cobra needs an account key and a commercial license; Silero runs locally with neither.
- The CSP allows `'wasm-unsafe-eval'` (WebAssembly only). The runtime (~14 MB) is copied from node_modules
  at dev/build time and loaded only in the notch, once per app session.
- Still true: requests act only on finished phrases, never interim captions; anything that deletes, sends or
  runs code asks first. Wake words and speaker verification remain future options if hold-to-talk isn't enough.

### Amendment (2026-10-12): speed

Measured on real runs and the notch (before → after):

- **Planning** (QUEUED → first step): 7–21 s on the main reasoning model, for plans that came back as one step.
  The planner now runs on the fast model (`OPENAI_ACTION_MODEL`) with a 6 s cap (past it, one step), and
  jev's multi-step question no longer counts GENERAL (writing or answering happens in any step), so "write a
  poem and list my files" isn't planned at all: 6.6 s → 2.7 s for that request; planned requests 2–3 s.
- **Press → listening**: 2.1 s → 0.13–0.16 s (first press after launch 0.28–0.36 s). The notch listens as soon
  as its own socket opens; the server holds the audio while it connects to the speech service (0.9–2.6 s
  measured) and transcribes it then. The screen probe, detector, recorder, devices, workspace and agents
  are warmed at startup.
- **Let go → run**: 0.49 s → 0.11–0.17 s. The transcript now carries `end` (where the final words end in the
  audio sent), so when the last speech has come back final the notch finishes at once instead of waiting for
  the server to close.
- **Steering**: in one flow, what's said while a run works is collected until the person pauses or lets go,
  then sent as one message, instead of interrupting the agent (restarting its turn) for every phrase.
- The installed app must be updated: an older build has no hold-to-talk, so its notch listens all the time
  and picks up nearby conversation, which interrupts runs.

### Amendment (2026-10-12): screenshots

- `take_screenshot` (Mac; worker + Python runner): an app's window (brought forward with `open -a` if needed,
  found through CoreGraphics) or the main screen, via `screencapture -x`, saved as a new PNG on the Desktop
  (macOS's naming) or a given folder/path inside home, never overwriting. `local`: no approval, like creating a
  file. It checks Screen Recording permission first (`CGPreflightScreenCaptureAccess`) and names the app macOS
  asks it of (the nearest `.app` the process was started from), instead of producing an empty image.
- Agents are told never to take screenshots with scripts or keyboard shortcuts, and never to say something
  can't be done before trying it in this run (a run had repeated an earlier run's failure without trying).
- Without permission the tool also _asks_ (`CGRequestScreenCaptureAccess`): macOS shows its prompt and lists
  the app under Screen & System Audio Recording (an app that never asked isn't listed, so it couldn't be found).
- A step of an acting capability (not GENERAL) that would finish without having used any tool is told once to
  try with its tools (`TRY_FIRST`, task-executor.ts): runs had answered from an earlier run's outcome instead of
  acting. Fact-based (were tools used?) and at most once, so a real answer still goes through.
- Permissions belong to the app that starts the worker or runner: in development that's the terminal running
  `pnpm dev`, not DoStack for Mac. Running desktop actions inside the Mac app is the follow-up that makes
  them DoStack's own.

## Consequences

- Mac users get DoStack as an app and voice from anywhere without the CLI; the CLI launcher stays for
  terminals and Windows until the Windows app.
- The app needs a reachable DoStack server; it doesn't run agents on the Mac itself (that is still the runner,
  ADR 0006).
- End-to-end tests drive the real app over the DevTools protocol with a synthesized voice
  (`pnpm --filter @agentos/desktop test:e2e`); Playwright's Electron launcher stalls with this Chromium.
- No auto-update yet (the `.zip` and block maps are there for it); it needs a place to publish releases.
