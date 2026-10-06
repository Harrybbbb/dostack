# ADR 0016: A voice shortcut that talks to any agent

- Status: accepted
- Date: 2026-10-07

## Context

Starting an agent by voice meant opening the web app, picking the agent, then clicking "Talk". The product
owner wants a keyboard shortcut that works anywhere on a Mac or a Windows PC: press it, say "Desktop agent,
open my notes" (or just "open my notes"), and it runs, without opening anything first.

## Decisions

### Addressing an agent by name

- `addressedAgent(text, agents)` (contracts `voice.ts`, mirrored in the CLI's `phrases.py`; one shared case file
  in `packages/contracts/fixtures/addressed-agent.json` keeps them identical) reads an agent's name at the
  start of a request: "Desktop agent, …", "ask the PR reviewer to …", "hey Jobs: …". A name only counts
  when followed by "agent", a pause (comma, colon, dash), the start of a request ("can you", "please") or
  nothing at all, so "notes app open" doesn't address an agent called Notes. Longer names win; names of five
  letters or more forgive one misheard letter. The name is removed from the objective.
- Saying only a name ("PR reviewer") picks that agent for the next request. Naming another agent while a run
  is going starts a new request for it instead of steering the run.

### When no agent is named, jev picks (the product owner's choice)

- `POST /v1/workspaces/:id/runs` starts a run that names no agent. It's created with the person's most
  recent agent (so a run always has an agent, and the fast path is unchanged) and `Run.pickAgent` when the
  workspace has more than one active agent.
- The worker adds one `choice` question to the jev routing request it already makes: the agents' names and
  descriptions as options. No extra round trip. At confidence ≥ 0.5 the run moves to that agent (and its
  current version) before planning; otherwise it stays with the person's latest agent. Either way an
  internal `run.agent_picked` event records it, and people see `run.agent { name }` ("Handed to PR reviewer").
- If jev is unavailable, the run keeps the person's latest agent. Requests the fast path handles skip the
  pick (they need no model, and the agent changes nothing about them).

### The shortcut

- ⌃⌥⌘D (Control-Option-Command-D) on a Mac, Ctrl+Alt+Space on Windows (`VOICE_HOTKEY`). The first default,
  ⌥⇧Space, clashed on the product owner's Mac: Option combinations type characters and assistants often
  watch Option-Space without registering it, so it can't be detected. With ⌘ held nothing is typed, and
  neither macOS nor common apps use ⌃⌥⌘D. `--keys` (or `dostack config set hotkey`) chooses and remembers
  another.
- **Outside the browser**: `dostack hotkey` (CLI) registers the shortcut with Carbon `RegisterEventHotKey`
  on macOS (no Accessibility or Input Monitoring permission, unlike a keyboard tap) and `RegisterHotKey` on
  Windows. A panel at the top of the screen shows who's listening, what was heard and what the run is doing,
  like a system notification: agent name, status on the right, one or two lines of text, an SF Symbol (or a
  live level meter) as the only color.
- **A native panel on a Mac.** The first version used Tk, which can't make a window transparent on macOS (it
  showed square black corners) and looked foreign. It's now AppKit through PyObjC (a macOS-only dependency):
  Liquid Glass (`NSGlassEffectView`) on macOS 26+, the HUD material before that, a non-activating `NSPanel`
  (it never takes focus), SF Pro, light/dark from the system, a short fade-in that respects Reduce Motion, and
  no Dock icon. Windows keeps a Tk flyout styled after Windows 11 (Segoe UI, 8 px corners, the system's app
  mode), which hands focus straight back after showing.
- The launcher's logic (`hotkey/launcher.py`) runs on its own thread and is tested without Tk. The microphone
  goes off after 12 s of silence, 6 s after a run finishes (time for a follow-up), at most 3 minutes per
  press, or when the shortcut is pressed again (what was said still counts).
- **In the web app**: the same shortcut while the app has focus, and "Talk to an agent" in the ⌘K palette,
  open the voice island in the same any-agent mode. Browsers can't register system-wide shortcuts.

## Consequences

- People can address any agent from anywhere; agents remain a name and a description (ADR 0005).
- A run's agent can change once, before planning; clients follow it (`run.agent` event, the run's agent).
- The panel can't be captured in automated screenshots (macOS Screen Recording permission). Check it by hand
  after changing `panel.py`.
