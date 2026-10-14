# DoStack: Progress & Handoff

> **For a new Claude Code session:** read this file first, then `CLAUDE.md`, then the relevant section of
> `IMPLEMENTATION_SPEC.md`. This file says where the project stands and exactly what to do next. Keep it
> updated at the end of every phase (tick boxes, update "Current state" and "Next step").

_Last updated: 2026-10-11 · Status: **all phases (0–7) complete, plus the UI refresh (ADR 0007), memory / interrupts / voice (ADR 0010) and DoStack for Mac with the voice notch (ADR 0017)**; changes are uncommitted (the user commits)._

---

## 1. What we're building

**DoStack** is a platform where users define AI agents (a **name and a description** of the job, ADR 0005)
and launch and supervise them from a **web app** or a **CLI**. Separate **workers** execute the runs with
**OpenAI** (generation, planning, tool use) and **jev** (TypeSafe System One: routing and review judgments)
through built-in capabilities: the user's **Mac apps**, **GitHub** pull requests, and **Claude Code** (DoStack
prompts and reviews it; it never writes code itself). Outward actions always wait for a person's approval.
**Local runners** let a user's machine do desktop and coding work for a hosted DoStack (ADR 0006).

The full product and engineering spec is `IMPLEMENTATION_SPEC.md` (source of truth). It is built in
**vertical phases**: each phase must compile, run, have tests, and meet its acceptance criteria before
the next one starts.

**Stack:** pnpm + Turborepo monorepo · Next.js 16 + Chakra UI v3 + `motion` (web) · NestJS 11 (API) ·
Nest standalone worker (BullMQ, OpenAI SDK, System One over HTTP) · PostgreSQL 17 + Prisma 7 (`packages/db`)
· Redis 7 · Better Auth 1.7 · Python 3.12 CLI + runner (uv, Typer, httpx, Rich, pydantic) · zod contracts ·
OpenAPI in `specs/openapi.yaml`.

---

## 2. Phase status

| Phase | Name                                                      | Status                                       |
| ----- | --------------------------------------------------------- | -------------------------------------------- |
| 0     | Repository foundation                                     | ✅ **Done**                                  |
| 1     | Auth and workspaces (Better Auth)                         | ✅ **Done**                                  |
| —     | UI redesign: Apple/iOS-inspired design system + motion    | ✅ **Done** (user-requested, between phases) |
| 2     | Agents (name + description, versioned)                    | ✅ **Done** (ADR 0004 → simplified by 0005)  |
| 3     | Durable runs (queue, worker, events, SSE, inspector, CLI) | ✅ **Done**                                  |
| 4     | Claude Code supervision                                   | ✅ **Done**                                  |
| 5     | Task graphs (planner, parallel steps, concurrency)        | ✅ **Done**                                  |
| 6     | Approvals, integrations, email, audit, limits, CSP        | ✅ **Done**                                  |
| 7     | Local runners                                             | ✅ **Done** (ADR 0006)                       |
| —     | UI refresh: dark mode, motion system, pointer, ⌘K         | ✅ **Done** (ADR 0007, user-requested)       |

---

## 3. Phase checklists

### ✅ Phase 0: Repository foundation (DONE)

- [x] pnpm 10 workspaces + Turborepo; Node ≥ 22.12 (developed on Node 26); Python 3.12 via uv
- [x] `apps/api` (NestJS), `apps/worker` (Nest standalone context), `apps/web` (Next.js), `cli/` (Python)
- [x] `packages/contracts` (shared zod schemas), `packages/config` (shared TS/ESLint config)
- [x] Docker Compose: PostgreSQL 17 + Redis 7 (`infra/compose.yaml`)
- [x] Startup config validation (zod) in every runtime; errors name variables, never values
- [x] `/v1/health` with real checks (Postgres `SELECT 1`, Redis ping, worker heartbeat count)
- [x] Worker heartbeat in Redis (`agentos:workers:<id>`, 30s TTL, refreshed every 10s, deleted on shutdown)
- [x] Pino logging, request IDs, consistent `{ error: { code, message, requestId } }` envelope, helmet
- [x] lint / typecheck / test / build scripts; Prettier; CI workflow (`.github/workflows/ci.yml`) incl. gitleaks
- [x] README, `.env.example`, `CLAUDE.md`, ADR 0001
- [x] Acceptance: setup from README works; CI fails on a type error / failing test (verified locally); no secrets tracked

### ✅ Phase 1: Auth and workspaces (DONE)

- [x] Better Auth inside the API at `/v1/auth/*` (email + password, bearer plugin, device-authorization plugin)
- [x] Web sign-up / sign-in / sign-out; every new account gets a personal workspace
- [x] Workspaces + memberships (OWNER / ADMIN / MEMBER) as our own Prisma models
- [x] Endpoints: `GET /v1/me`, `GET/DELETE /v1/me/sessions[/:id]`, `GET/POST /v1/workspaces`,
      `GET /v1/workspaces/:id`, `GET/POST /v1/workspaces/:id/members`, `PATCH/DELETE /v1/workspaces/:id/members/:userId`
- [x] Global `SessionGuard` (cookie or bearer) + `WorkspaceAccessGuard` (non-members get **404**; wrong role gets **403**)
- [x] CLI device login (RFC 8628): `dostack auth login|status|logout`, `dostack workspace list|use`
- [x] CLI token storage: OS keychain via `keyring`; `0600` file fallback; `AGENTOS_TOKEN` for CI; tokens never printed
- [x] Session revocation from web (Settings → Signed-in devices), by id; tokens never exposed to browser JS
- [x] CSRF: Better Auth origin check forced on in all envs + our Origin check on cookie writes
- [x] Rate limiting keyed on the real client IP (`TRUSTED_PROXIES` → Express `trust proxy`)
- [x] Cursor pagination on all list endpoints (`pageQuerySchema` + `toPage`)
- [x] OpenAPI updated; ADR 0002; `docs/security.md`
- [x] Acceptance: web + CLI identify the same user/workspaces (verified end to end); cross-workspace access fails
      safely (integration tests); CLI never prints credentials (tests + manual check)

### ✅ UI redesign: Apple/iOS-inspired (DONE)

- [x] Design tokens: Apple system colors, Inter with optical tracking, grouped grey canvas, glass materials (`apps/web/src/theme`)
- [x] Glossy pill buttons, filled iOS text fields, glass menus, iOS-alert dialogs, Dynamic Island toasts
- [x] Translucent sidebar with iOS Settings-style icon tiles and a sliding spring highlight; frosted toolbar with live status pill
- [x] Inset-grouped lists (`Panel`, `GroupedList`, `GroupedRow`), segmented control in Settings, Contacts-style avatars
- [x] Auth screens as a Mac window on a dot grid; CLI code shown as one-time-code boxes
- [x] Motion: springs, blur-in staggered reveals, list enter/exit; respects reduced motion; SSR content never hidden pre-hydration
- [x] ADR 0003 (supersedes the spec §10A dark-rail/violet direction)

### ✅ UI refresh: dark mode, motion system, adaptive pointer (DONE, ADR 0007)

- [x] Light and dark appearances for every semantic token; no-flash `<head>` script; System/Light/Dark preference
      (toolbar toggle with circular View Transition, user menu, Settings → Appearance previews, ⌘K)
- [x] One motion system: `theme/motion.ts` (durations, easings, springs) feeds theme tokens and `motion` variants;
      hover/press presets in `theme/interactions.ts`; ad-hoc springs replaced
- [x] iPadOS-style adaptive pointer (`components/cursor`): morphs into small controls, swells over cards/rows,
      native I-beam in text fields; always on for mouse/trackpad (no setting, product owner's call); immediate
      (no trailing) under reduced motion
- [x] ⌘K command palette (pages, live agent search, run an agent, actions, appearance)
- [x] Shell: ambient light, scroll-aware glass toolbar with search and theme toggle, live pending-approvals badge
- [x] Interactive surfaces: spotlight + lift cards (agents, overview quick actions), hoverable run rows (shared
      `RunRow`), `EmptyState`, run activity as an animated timeline, iOS-green switches, neutral keycaps
- [x] Tests: cursor targeting, command filtering, preference storage, theme script (web 80 tests)

### ✅ Memory, interrupts and voice commands (DONE, 2026-10-02, ADR 0010)

- [x] **Memory** (internal, never shown): `AgentMemory` per person per workspace (migration
      `20261002133333_memory_and_interrupts`). Worker recalls facts + the person's 5 recent runs into each step's
      instructions (`apps/worker/src/memory`); learns after each run on the `agentos-memory` queue (one model call,
      `save_memories` add/update/delete, only the person's own words, secrets refused, ≤ 200 per person,
      embeddings via `text-embedding-3-small` with word-matching fallback). Sweeper re-queues missed runs. Removing
      a member deletes their memories. `MEMORY_ENABLED`, `MEMORY_EMBEDDING_MODEL`.
- [x] **Interrupts**: `POST /v1/workspaces/:id/runs/:runId/messages` (`RunMessage`, `user.message` event, pending
      approvals withdrawn, parked runs resume, 409 when finished, audit `run.interrupted`). Redis control signal
      aborts the in-flight model call/tool; executors deliver messages between turns; runs never finish with an
      undelivered message (late ones become a follow-up step). Cancel uses the signal too (~60 ms).
- [x] **Voice**: API WebSocket `/v1/voice/listen` relays 16 kHz PCM to Deepgram (`nova-3`, `multi`) with the server
      key and returns only words; `GET /v1/voice`. Web: AudioWorklet capture, `VoiceProvider` (one session across
      pages), `VoiceDispatcher` (first phrase starts a run, later phrases interrupt it, "stop" cancels), Dynamic
      Island pill with live captions; "Say it" in the run dialog and "Talk" in the run composer. CSP/Permissions-Policy
      updated. `DEEPGRAM_API_KEY` (+ model/language/session limit).
- [x] **Voice, take two**: requests start only once the sentence is finished (phrase batcher, web + CLI);
      `followUpOf`/`source` on runs (migration `20261002163140_run_input_source_and_follow_ups`) so answers to a
      finished run continue it; spoken "yes/no" decides approvals; Deepgram keyterms (common apps + the person's
      agent names and quoted names from memory); agents act with sensible defaults; desktop `create_folder`,
      `create_file`, `open_in_app` (local, home-only, never overwrite; worker + runner). Fixed: a `\p{L}` regex in
      a tool schema made OpenAI reject every desktop request. Verified live: the spoken "create a folder on my
      desktop … open it in VS Code and add an index.html" became one run that did all three without questions.
- [x] Run page composer to interrupt by typing; activity shows "You" / "You said" and "Approval withdrawn".
- [x] CLI: `dostack run interrupt RUN TEXT`, `i` in the `dostack do` dashboard, new event lines.
- [x] **Voice in the terminal**: `dostack voice [AGENT]` (full-screen, `--plain` for lines) and `v` in the `dostack do`
      dashboard; `sounddevice` + `websockets` deps; voice band with level meter and live captions; macOS mic-permission
      hint. Verified end to end against the live API/worker (real voice relay, replayed speech as the mic): phrase 1
      started a run, the dashboard switched to it, phrase 2 acted as soon as it was spoken. CLI tests 130.
- [x] Verified live with the real model: memory learned and recalled ("Which song…?" → "Galat Karam"), extraction
      attempt refused, typed interrupt cut an essay mid-generation, voice (synthesized speech via a stubbed mic)
      started a run and steered it, follow-up step on a late message; desktop + 375px, light + dark, console clean.

### ✅ Low-latency voice to action (DONE, 2026-10-04, ADR 0011)

- [x] Baseline from the event log (79 runs): spoken runs took p50 25.0 s / p95 31.8 s from creation to the
      first action; the causes were jev → OpenAI planner (7–12 s, plans then merged into one step) → a
      non-streamed first turn, plus a 1.2 s client pause.
- [x] Fast path (`apps/worker/src/runs/fast-path.ts`): clear desktop commands (open a known app, create a
      folder/file at a named place, open "it" in a known app) become the step's first turn with no model
      call; failures hand over to the model. Not for follow-ups.
- [x] Planner only when ≥ 2 acting capabilities exist and jev says the request needs more than one;
      memory recall overlaps routing; the planner never adds question-only steps.
- [x] Streamed OpenAI turns: read/local calls start as soon as their arguments are complete (in order,
      never outward, deduped). Later calls of a turn don't run after a failed/rejected one, and wait behind
      one awaiting approval; resume handles a half-answered turn.
- [x] Client: 0.7 s pause when the request sounds finished (web + CLI `phrases.py`); spoken runs send
      `timing` (internal `run.created` payload only).
- [x] Instrumentation: internal `run.latency` event + worker log; `pnpm --filter @agentos/worker latency`
      (p50/p95, `--since/--until/--source`); opt-in real-model benchmark `AGENTOS_BENCH=1`
      (`test/latency.bench.spec.ts`, tools only pretend). Measured: fast path first action p50 70 ms /
      p95 99 ms; several-action desktop request on the model path p50 2.7 s (was 9–15 s with the planner).
- [x] Desktop steps on a fast model (`OPENAI_ACTION_MODEL`, default gpt-4.1, falls back to `OPENAI_MODEL`
      if it fails before acting), the idea taken from Browser Use's jev-ultrafast. Model-path desktop requests: first action
      p50 1.4–1.6 s (was ~3 s), several actions done in 5.4 s (was 12.9 s). gpt-5 keeps answers, GitHub,
      Claude Code, planning and memory.
- [x] **jev does the desktop tool calling** (`runs/jev-actions.ts`, owner's call: jev for actions, OpenAI for
      writing / PR review / code): the routing request also asks jev, per part of the request, for the action
      and its arguments (picked from spans of the person's words and installed apps); confident answers run
      directly, OpenAI only writes note/file content, anything unsure → OpenAI tool loop. Live: YouTube,
      websites, folder + Finder act in ~0.45 s with no OpenAI call; a written note in ~1.4 s.
- [x] Fixed requests mixing (a PR review got an "implementation MD" step from the previous run of another
      agent): follow-ups only for the same agent within 3 min (web + CLI) / 10 min (worker), and only if jev
      judges it a continuation (`continues_previous`, same request); otherwise the old request never reaches
      the plan or prompts. New `set_volume` desktop tool (worker + runner + jev action). Steps show numbers,
      not internal keys (browser-checked, desktop + 375px light).

### ✅ Google Calendar + Gmail (DONE, 2026-10-04, ADR 0013)

- [x] Migration `20261004150000_google_calendar_and_gmail` (providers GOOGLE_CALENDAR, GMAIL; capabilities
      CALENDAR, EMAIL). `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in `.env` (API + worker).
- [x] API OAuth: authorize (PKCE, one-time Redis state) → `/v1/integrations/google/callback` → encrypted refresh
      token; missing scopes refused + revoked; check; disconnect revokes. 5 integration tests with a stub Google.
- [x] Worker: Google client (refresh + cache, `invalid_grant` → not working); CALENDAR (list, free time, add =
      local; invite/reschedule/cancel = approval, title check) and EMAIL (search, read, draft = local; send =
      approval, safe MIME, threaded replies). Current date/time in every agent prompt.
- [x] Web: Google Calendar + Gmail cards and pages (sign in with Google, connection, abilities, results);
      approvals show To/Cc/Subject/When/Guests/Where. Browser-checked (dark desktop, light 375px, console clean);
      live API built the consent URL with the configured client.
- [x] Calendar actions (invite, reschedule, cancel) run without approval (owner's call); only sending email asks.
- [x] Fixed: time zone and free time used endpoints outside `calendar.events` (now events list only; guard test).
- [x] Google Cloud set up by the owner; a real invite to a guest worked end to end.
- [ ] Connect both for real and try "what's on my calendar tomorrow" / "summarize my unread email".

### ✅ jev for bounded decisions (DONE, 2026-10-04, ADR 0012)

- [x] Researched the open-source jev ecosystem (Codex Router, Jev Review, Winnow, Blink, Canny,
      agent-desktop) and applied what fits.
- [x] Thinking tiers: the routing request also asks jev quick / careful / deep (`runs/tiers.ts`); quick →
      fast model, deep → reasoning effort medium; reviews and coding never quick. 12/12 graded right.
- [x] `find_pull_requests`: code lists repos / login / PRs, jev picks the repo from spoken words (11/11 on
      the real 35-repo list, ~360 ms), closest repos instead of guesses when unsure. A real run had spent
      97 s searching 35 repos one by one.
- [x] PR triage: jev ranks files by review risk, `diffWithinBudget` spends the 12k budget on careful files
      first (excerpts when too big). Verified on 3 real public PRs.
- [x] jev's "accomplished" check runs after finishing and judges action evidence: quick answers p50 1.26 s
      (was 1.97–2.47 s).
- [ ] Next candidate: agent-desktop (accessibility-tree computer use) as a new capability (needs a decision).

### ✅ People never see internals; agent guardrails (DONE, 2026-10-02, ADR 0009)

- [x] API public projection for events (REST + SSE): plain `action.started/finished`, no tool names/args/routing/
      checks/logs; cursor skips hidden rows. `Run.usage`, `Task.capability`, `Approval.action` removed; approval
      details allowlisted with friendly labels (scripts never shown, including old approvals).
- [x] Worker: plain-language action summaries, `CONFIDENTIALITY` rules in every prompt, `redactInternals` on all
      user-facing text, script `guard` (secrets) and `alwaysAsk` (shell), plain errors with operator detail in logs.
- [x] Web/CLI/TUI render only the public events. Verified: raw API responses contain no internal names; a live
      prompt-extraction attempt was refused.

### ✅ YouTube/web tools, honest results, "Run Mac scripts without asking" (DONE, 2026-10-02)

- [x] `open_url` and `play_youtube` desktop tools (`local`, no approval) in the worker and the Python runner;
      parity test between worker desktop tools and `RUNNER_TOOLS`.
- [x] Agents must report only what tools confirm (script without output = "not confirmed").
- [x] `Workspace.autoApproveScripts` (migration `20261002130000_workspace_auto_approve_scripts`), owner-only
      `PATCH /v1/workspaces/:id`, audit `workspace.settings_changed`, web Settings → Workspace → Agent permissions,
      worker gate via `ownerCanTrust` (run_applescript only). ADR 0008 amendment.

### ✅ Faster runs, no approvals for local actions, full-screen CLI dashboard (DONE, 2026-10-02)

- [x] New `local` tool effect (ADR 0008): open_app, create_note, create_reminder run without approval (still
      restart-safe and logged); run_applescript, GitHub posts and Claude Code stay `outward` (approval).
- [x] `OPENAI_REASONING_EFFORT` (default `low`, reasoning models only); single-capability plans run as one task;
      planner/desktop prompts avoid extra steps. Measured: General question ~8s, read-only desktop task ~5s.
- [x] `dostack do` opens a full-screen dashboard (`tui/dashboard.py`): agents + details, task input, live run
      (steps, activity, header with state/elapsed/steps), approval card (a/r/l, reject note), result card,
      recap after quitting. `--inline` keeps the scrolling flow; small terminals fall back automatically.
- [x] Dashboard hardening + polish (2026-10-05): Rich counted Devanagari vowel signs (Mc) as 0 cells, so Hindi
      text overflowed, wrapped and scrolled the screen; `output/widths.py` makes Mc one cell (as terminals draw
      it). `tui/terminal.py` turns autowrap off, erases each line before drawing and syncs frames, so an odd
      glyph can't corrupt other rows. Bracketed paste (newlines never submit), cursor editing (←→, home/end,
      ctrl+w), ↑↓ recalls earlier tasks, typing filters agents, two-line agent rows, wrapped activity log
      that stays visible under approval/result cards, "window too small" screen.
- [x] Tests: worker (local effect, plan collapse, effort), CLI dashboard (keys, approvals, rendering); 102 CLI.

### ✅ Interactive terminal UI for `dostack do` (DONE, 2026-10-02)

- [x] `cli/src/agentos_cli/tui/`: dependency-free key input (`keys.py`, termios/msvcrt), Rich widgets
      (`select` with type-to-filter, `choose` button row, `ask_text`), a live `RunView` (event log with icons,
      transient status bar with spinner/elapsed/steps, approval card, result card) and the `Flow` itself.
- [x] Used only when stdin and stdout are terminals; pipes/CI/tests keep the plain output.
- [x] Fixed while testing: restarting a Rich `Live` reuses its old height and erased lines printed during an
      approval (now a fresh `Live` per segment); wrapped event lines keep their indent.
- [x] Verified in an emulated terminal (pyte) against the live API and a scripted API; 98 CLI tests.

### ✅ User-facing cleanup: no plumbing, Integrations revamp, `dostack do` (DONE, 2026-10-02)

- [x] Overview: System status panel and the toolbar status pill removed; "Your agents" panel added next to Recent
      runs. Health remains in `dostack health` / `/v1/health` (APIs unchanged).
- [x] Integrations: a catalog of cards (GitHub only); `/integrations/github` is a guided 3-step token setup
      (pre-filled GitHub link, required permissions, paste + verify), then connection details (check, replace,
      disconnect) and what agents can do. Members see a read-only note. Runtime and runner panels removed from web.
- [x] CLI `dostack do [AGENT] [TASK]`: asks for the workspace (and can remember it), lists agents, takes the task,
      streams the run, and asks Approve? y/n/later inline. Bare `dostack` in a terminal opens it. `runner` hidden.
- [x] Fixed: CLI event lines printed literal `[dim]…[/]` markup; warning (`log`) events printed raw JSON.
- [x] Tested as an owner in the web app (bad and rejected tokens, 375px) and as a developer with a real device
      login and interactive `dostack do` in a pseudo-terminal. Runs fail only because the `.env` provider keys are
      rejected (known, §4).

### ✅ Rename to DoStack + new logo (DONE, 2026-10-02)

- [x] Product name **DoStack** everywhere users see it (web, emails, API messages, CLI help, docs, OpenAPI).
- [x] CLI command is `dostack`; config folder `~/.config/dostack`, falling back to an existing `~/.config/agentos`
      so existing logins keep working (tested).
- [x] Logo (second take, after the owner asked for something subtler, like heyclicky): a monochrome glyph, a
      check over two stacked lines in thick rounded strokes and the current text color, plus a lowercase "dostack"
      wordmark. The check redraws on hover. Favicon `app/icon.svg` follows light/dark.
- [x] Internal identifiers intentionally keep `agentos` (see CLAUDE.md "Naming").
- [x] Icons made monochrome: bare line icons in the sidebar; `IconTile`/`MonogramTile` are thin bordered squares
      (the color prop was removed); the approvals count and empty-workspace art are neutral too (ADR 0007 amendment).

### ✅ Removals requested by the product owner (DONE, 2026-10-02)

- [x] **Email verification removed**: no verification email at sign-up; Better Auth's `/send-verification-email`
      and `/verify-email` are disabled; `emailVerified` is gone from `/v1/me`, contracts, OpenAPI, CLI and the
      Profile panel (the DB column stays because Better Auth requires it).
- [x] **Email invitations removed**: invitations module, `/v1/workspaces/:id/invitations*`, `/v1/me/invitations*`,
      contracts, OpenAPI, web (banner, pending panel, "Send invitation"), and the `invitations` table
      (migration `20261002120000_remove_invitations`). People sign up, then an owner/admin adds them by email.
- [x] **Workspace usage summary removed** (`/v1/workspaces/:id/usage`, `UsageSummary`, the Settings panel).
      Per-run token accounting and budgets are unchanged.
- [x] **Adaptive pointer has no off switch** (removed from Settings, user menu and ⌘K).
- [x] Fixed: the add-member form was light-only in dark mode.
- [x] Tests: integration tests assert the removed routes 404 and that sign-up sends no email.

### ✅ Phase 2: Agent CRUD and contracts (DONE)

Spec: §5, §6, §7, §10A-B/C, §14 Phase 2. Decisions: ADR 0004, **simplified by ADR 0005** (product owner direction:
agents are a name + description; runtime is OpenAI + jev with built-in desktop / GitHub / Claude Code capabilities).

- [x] Prisma: `Agent` (name, `sortName`, description, `currentVersion`, ACTIVE/ARCHIVED, createdBy) and immutable
      `AgentVersion` (version, description). Migrations `20261001163550_agents` then `20261001180000_simplify_agents`
      (drops the first build's config/instructions, keeps existing rows). A description change appends a version;
      renames don't. Runs (Phase 3) will record `(agentId, version)`.
- [x] Endpoints behind `WorkspaceAccessGuard`: `GET/POST /v1/workspaces/:id/agents`, `GET/PATCH/DELETE …/:agentId`
      (DELETE = idempotent archive), `POST …/restore`, `POST …/duplicate`, `GET …/versions`. List: `q`, `status`
      (ACTIVE/ARCHIVED/ALL), `sort` (updated/created/name), keyset cursor embedding the sort. PATCH takes
      `expectedVersion` (409 `VERSION_CONFLICT`); archived agents can't be edited. No `validate` (nothing to validate).
- [x] Contracts: `agents.ts` (strict create/update schemas: name ≤ 80, description 1–2,000 chars).
- [x] Roles: any member views/creates/duplicates; creator + ADMIN/OWNER edit/archive/restore (`canEdit`).
- [x] OpenAPI agents section (Redocly lint: 0 errors).
- [x] Web: Agents library (search, Active/Archived, sort, load more, empty/loading/error/no-results); single-form
      editor (name + "What does this agent do?" with examples: Desktop agent, PR reviewer, Coding supervisor);
      agent page with description and version history; disabled "Save and run · Phase 3". Textareas now use the
      filled field style.
- [x] CLI: `dostack agent list|get|create|archive` (`create --name … -d TEXT | -f FILE|-`, `--json`, `--workspace`).
- [x] Tests: contracts 31, api unit 59, api integration 45, web 54, CLI 65.
- [x] Acceptance: agents persist (verified after a full restart, before the simplification; DB-backed since);
      invalid input rejected with field errors (API, web, CLI); list/detail workspace-scoped (404 across tenants).

### ✅ Phase 3: Single durable run (DONE)

- [x] `packages/db` (`@agentos/db`): Prisma schema, migrations, generated client, `appendRunEvent` (gap-free per-run
      sequence), `lockRun` (row lock), `addRunUsage`. API and worker both use it.
- [x] Models: `Run` (records `agentVersion`, idempotency key, usage, `deadlineAt`/`remainingMs`), `Task` (DAG via
      `dependsOn`, resumable `state`), `RunEvent`, `ApprovalRequest`. Migrations `…_runs`, `…_run_pause_budget`.
- [x] API: create (idempotent, archived → 409), list (status/agent filters), get, tasks, events (`afterSequence`),
      SSE stream (replay + Last-Event-ID + heartbeat + `end`), cancel; approvals list/approve/reject. Starter or
      ADMIN/OWNER may cancel/decide. BullMQ producer (test prefix isolated). Status transitions validated
      (`canTransitionRun`).
- [x] Worker: BullMQ consumer, per-run Redis lock, `RunEngine` (route → optional plan → parallel DAG scheduling →
      park/resume → finish + jev verification), `TaskExecutor` (OpenAI tool loop, persisted after every step,
      outward tools gated by approvals, at-most-once via an `executing` marker), sweeper (lost jobs, stale
      approvals → TIMED_OUT). OpenAI + System One clients behind interfaces; missing OpenAI key → clear FAILED.
- [x] Desktop capability (macOS AppleScript via argv): list/open apps, notes list/read/create, reminders
      list/create, `run_applescript`. Outward actions always need approval.
- [x] Web: Run button + dialog (agent page, menu, "Save and run"), Runs list, live run inspector (SSE), approval
      cards, Approvals inbox; nav items enabled.
- [x] CLI: `run create|list|get|logs [--follow]|cancel`, `approvals list|approve|reject`; SSE reconnect from last
      sequence; Ctrl+C stops following and only cancels if the user confirms.
- [x] Tests: worker engine integration 12 (own `_worker_test` DB), API runs/approvals integration 8, CLI 8 new.
- [x] Verified end to end in the browser with a scripted OpenAI-compatible mock (run → approval → reject → result).

### ✅ Phase 4: Claude Code supervision (DONE)

- [x] `CLAUDE_CODE` capability: `inspect_folder`, `run_claude_code` / `continue_claude_code` (outward; headless
      `claude -p --output-format stream-json --permission-mode acceptEdits`, progress streamed as
      `claude_code.output` events), `show_changes`, `review_changes` (jev score + risk check on the diff).
- [x] Folder allowlist (`CLAUDE_CODE_ROOTS`, symlink-safe), process-group cancellation, timeouts, DoStack
      secrets stripped from the child env, sign-in failures explained (`ANTHROPIC_API_KEY` passthrough).
- [x] Tests: 11 capability tests with a fake `claude` binary in a temp git repo.

### ✅ Phase 5: Task graphs (DONE)

- [x] jev `noul` decides multi-step; OpenAI `submit_plan` → validated DAG (≤ 8 steps, unique keys, known
      capabilities, no cycles; invalid → single step). Ready steps run in parallel (`RUN_MAX_PARALLEL_TASKS`),
      dependents of failed steps are SKIPPED, run FAILED with the first error, summary of all steps.
- [x] Per-workspace concurrency (`WORKSPACE_MAX_ACTIVE_RUNS`) via an expiring Redis semaphore; inspector shows
      step dependencies.
- [x] Tests: DAG parallelism, skip-on-failure, invalid plan fallback, lock + slot behaviour against Redis.

### ✅ Phase 6: Approvals, integrations, hardening (DONE)

- [x] Approvals inbox (web + CLI) and inline approval cards (exact details, optional note).
- [x] GitHub integration: token verified with GitHub, AES-256-GCM at rest (`ENCRYPTION_KEY`, HKDF), only a hint
      shown; `GITHUB` capability (list repos/PRs, read PR + diff, jev assessment; comments and reviews outward).
- [x] Audit log (membership, agents, runs, approvals, integrations, runners) + Settings panel.
- [x] Email via dev mailbox (`MAIL_TRANSPORT=dev`, `/dev/mailbox`): password reset (revokes other sessions).
      Verification and invitations were built here and later removed (see "Removals" above).
- [x] Redis-backed Better Auth rate limits (`customStorage.consume`), run-creation limit, OpenAI token budget
      per run, approval TTL, event retention, CSP header.
- [x] Integrations page: GitHub, runners, and runtime status from worker heartbeats (provider keys reported as
      missing / unchecked / working / **rejected**).
- [x] Tests: platform integration (GitHub stub, password reset, audit, runtime, rate limit), GitHub capability,
      secrets, provider fallback.

### ✅ Phase 7: Local runners (DONE)

- [x] `Runner` (hashed scoped token, capabilities, heartbeat) and `RunnerAction`; API management routes and the
      runner protocol (`/v1/runner/heartbeat|claim|actions/:id/progress|result`, long-poll, `SKIP LOCKED`).
- [x] Worker dispatches DESKTOP / CLAUDE_CODE tool calls to an online runner after approval; local fallback per
      `WORKER_LOCAL_EXECUTION` (default on outside production); revocation returns claimed work.
- [x] Python runner: `dostack runner register|start|list|revoke|forget`, tool implementations mirroring the
      worker, own folder allowlist, batched progress, backoff, stops on revocation.
- [x] Verified live: mock-model worker (local execution off) → Python runner executed `inspect_folder` → run
      SUCCEEDED; revoking in the UI stopped the runner.
- [x] "Expansion": any OpenAI-compatible endpoint via `OPENAI_BASE_URL`; jev remains the decision model.

### ✅ Voice shortcut: talk to any agent (DONE, 2026-10-07, ADR 0016)

- [x] Addressing agents by name: `addressedAgent` (contracts) = `addressed_agent` (CLI), one shared fixture.
- [x] `POST /v1/workspaces/:id/runs` (no agent named) → `Run.pickAgent`; the worker's jev routing request picks
      the agent (≥ 0.5, else the person's latest); `run.agent_picked` (internal) → `run.agent { name }` (public).
- [x] Web: ⌃⌥⌘D / Ctrl+Alt+Space in the app and "Talk to an agent" in ⌘K open the island in any-agent mode;
      stop now also cancels a session that is still connecting.
- [x] CLI: `dostack hotkey [--keys]`: global shortcut (Carbon / RegisterHotKey, no extra permissions), a native
      glass panel on a Mac (AppKit, Liquid Glass, non-activating) and a Windows 11-style Tk flyout, following the
      run, approvals by voice, mic timeouts. Mac shortcut ⌃⌥⌘D (⌥⇧Space clashed); `--keys` is remembered.
- [x] Checks: unit (contracts, web, CLI incl. a real macOS hot key registration), integration (API + worker,
      jev pick). **Not yet pressed by a person**: the panel and the real shortcut — see Next step.

### ✅ DoStack for Mac + the voice notch (DONE, 2026-10-11, ADR 0017)

- [x] `apps/desktop` (Electron 44.4.5, esbuild bundle, no runtime `node_modules`): the web app in a Mac window
      (hidden title bar, traffic lights over the sidebar via `html[data-desktop="mac"]`, close hides, remembered
      frame, native menus with Go ⌘1–5 / Settings ⌘, / Change Server…, right-click menu with spelling, menu bar
      icon with Talk to an Agent + Open at Login, single instance, chrome follows light/dark). Connect screen
      (`dostack-app://local/connect.html`) when the server is unreachable or to change it (https except on this Mac).
- [x] Security: context isolation, sandbox, fuses (no run-as-node / inspect / NODE_OPTIONS, asar integrity,
      cookie encryption), microphone for DoStack's origin only (audio), no new windows/webviews, other links open
      in the browser, Google sign-in stays in the window (ADR 0013). Bridge only on DoStack's origin; every IPC
      message sender-checked and zod-validated (contracts `desktop.ts`, zod-free `desktop-bridge.ts`).
- [x] Voice notch: transparent non-activating panel over the hardware notch (exact size from `NSScreen` via JXA;
      drawn notch on other displays), click-through outside the shape, ⌃⌥⌘D global shortcut (or the menu bar
      icon, or ⌘K in the window). Web page `/notch` + `NotchController` (reuses `VoiceController`; follows the run
      over SSE; Approve/Reject/Open/Stop; compact strip while a run works quietly; CLI launcher timings).
- [x] Fixed while testing: notch audio stayed suspended without a click (`autoplayPolicy` + `resume()`),
      StrictMode effect cleanup detached the controller (now `connect()`), sign-in lost on restart (cookies
      flushed after navigation and before quit; SIGTERM quits cleanly), hydration mismatch on `/notch`, the
      custom-scheme page's "null" origin (`isLocalPage`), and the drawn window chrome on sign-in inside the app.
- [x] `.dmg`/`.zip` (`pnpm --filter @agentos/desktop dist:mac`), ad-hoc signed without a Developer ID; Developer
      ID + notarization picked up from `CSC_*` / `APPLE_*`. Icons from the logo (`scripts/make-icons.mjs`).
      **Built: Apple silicon** (`release/DoStack-0.1.0-arm64.dmg`). The Intel build is configured but wasn't
      built: its Electron download from GitHub stalled (network); rerun `dist:mac`.
- [x] Checks: contracts 88, web 108, desktop 16 unit tests; end-to-end (`test:e2e`): real app + real speech service
      with a synthesized voice: sign in, window chrome, "What is the capital of France?" → run → "Done … Paris" →
      Open → run page → notch folds away. Packaged app: signature valid, Info.plist mic text, fuses read back,
      launches and loads both windows. Web in a browser unchanged (desktop + 375px, console clean).
- [x] One flow (ADR 0017 amendment, after the owner's first real use: pauses had split one request into
      several runs, and "Okay. Okay." started one): while open, the notch always listens (reconnects when the
      speech session ends), and everything said steers or **continues** the session's run (`continue: true`
      on run messages; SUCCEEDED/FAILED → QUEUED; the worker adds a follow-up step). Only "stop" or naming
      another agent starts a new run. Repeated fillers ignored (contracts + CLI). The notch shows the newest
      step's answer; the run page reconnects when a finished run starts again. Summaries no longer add
      "nothing failed". Checks: contracts 93, web 112, worker 224 + integration 59, api integration 92, CLI 198,
      desktop end to end: "What is the capital of France?", 16 s pause, "And what about Japan?" → one run, two
      steps, notch shows "Japan's capital is Tokyo." and is still listening.
- [x] Agents see the computer's files (ADR 0017 amendment): `list_folder`, `find_files` (incl. Git
      repositories), `read_file` run at once; `move_to_trash` asks first (exact items, Finder Trash, never a
      top-level folder). Worker + Python runner + `RUNNER_TOOLS`; `items` shown on approvals. Approvals from any
      run pop up in the notch (Approve / Reject / Open, mic off). Runs go QUEUED → RUNNING (no "Planning" for
      one-step requests); the run page shows steps only when there are several. Verified live in a scratch
      folder: "how many git repositories…" → looked and answered (2 repos, 3 folders, 2 files), RUNNING →
      SUCCEEDED; "delete notes.txt" → approval in the notch → Reject → file kept, honest summary.
- [x] Hold to talk + speech gate (ADR 0017 amendment, 2026-10-12; the owner chose hold-to-talk + Silero over
      always-listening + Picovoice): Carbon helper `native/hotkey.swift` (down/up, exclusive, no extra permissions,
      universal binary, tap-only fallback); `NotchController.press/release`; Silero VAD v5 in the notch page
      (onnxruntime-web 1.30.0, wasm) gating audio with pre-roll/hangover; `keepalive` client message; CSP
      `'wasm-unsafe-eval'`. Checks: desktop unit (incl. the real helper registering exclusively), web voice 40,
      end to end: held "What is the capital of France?" → let go → Paris; held "And what about Japan?" → same run
      → Tokyo, with fewer than 75% of the held audio sent. Measured: 8 s of loud noise → 0 chunks sent.
- [x] Speed (ADR 0017 amendment, 2026-10-12): planner on the fast model with a 6 s cap and GENERAL not counted
      as a capability (real runs had waited 7–21 s for one-step plans); notch listens on socket open (press →
      listening 2.1 s → 0.13 s; first press 0.3 s); finishing on release when the last words are final (`end`
      on transcripts; let go → run 0.49 → 0.11 s); steering batched per pause/release; startup warm-up.
- [x] Screenshots (ADR 0017 amendment, 2026-10-12): `take_screenshot` (window or screen, no approval, never
      overwrites, permission checked with the app named), worker + runner; agents must try before saying
      something can't be done. Live: "Take a screenshot of my notes and save it on desktop" → tool ran at once,
      reported that Terminal (which runs `pnpm dev`) lacks Screen Recording. Real captures verified in tests.
- [x] The tool now requests Screen Recording when missing (so Terminal appears in the list), and acting steps
      that never used a tool get one push to try (the "answered from memory" bug: tests + live, the
      screenshot run now calls the tool). Worker integration 62.
- [x] Recovery (2026-10-12): closing the Terminal that ran the dev app killed the shortcut helper (SIGHUP) and
      left the notch unloaded (server down), so the shortcut did nothing. Now: the helper ignores SIGHUP and is
      restarted if it stops; the notch retries loading; the connect screen goes back to DoStack when it answers;
      the window reloads after any page exit. Verified: server down → up, then SIGHUP → app, helper and pages
      recover and the shortcut stays registered.
- [ ] Allow Screen Recording for Terminal (the worker's host in development), restart Terminal + `pnpm dev`,
      then retry the screenshot.
- [ ] **Hold-to-talk with the real keyboard** needs a person: press and hold ⌃⌥⌘D, speak, let go.
- [ ] Seen again 2026-10-12: with planning skipped, a DESKTOP step answered "what files are in …" from the
      previous run's summary without looking (missed a file). Same root cause as below.
- [ ] Found while checking: a DESKTOP step claimed "I opened Notes and wrote an essay" with no actions at all
      (one model call, no tool calls). Agents must not claim actions no tool confirmed; needs a guard.
- [ ] **Not yet seen by a person**: the notch over the real menu bar, click-through, and the real microphone
      prompt (automated screenshots can't capture other apps' screen) — see Next step.

### Upcoming (requested 2026-10-07, in this order)

- [ ] Local triggers (#9): watchers on the runner start runs (a file lands in a folder, an app opens, login).
- [ ] Screen control (#7): OpenAI computer use for apps without scripting; approve once per task, again before
      anything that sends, deletes, buys, submits or types into a password field (refused).
- [ ] Teach by showing (#8): record clicks + typing (paused in password fields), reviewed before saving,
      encrypted; replays adapt via screen control.

### ✅ Windows desktop support (DONE, 2026-10-06, ADR 0015)

- [x] DESKTOP has a Mac and a Windows variant (`desktopCapabilityFor`, `capabilities/desktop/platform.ts`).
      Same tool names where they mean the same; Windows has no Notes/Reminders and `run_powershell` replaces
      `run_applescript` (always asks, never `ownerCanTrust`; refuses credential stores, `~/AppData`, env dumps).
- [x] `runnerAware` resolves DESKTOP by the online runner's reported platform (else the worker's own);
      `TaskExecutor` uses `resolveCapability`; the fast path / jev actions fall back to the model when the
      resolved desktop lacks a tool. The worker never runs another platform's action itself.
- [x] `windows.ps1` (worker) = `runner/windows.ps1` (CLI), byte for byte: apps by name (aliases incl. Mac names,
      Start menu, Store apps), focus running apps, open apps list, Core Audio volume, links, files. Values only
      as environment variables; `-EncodedCommand`, size guarded under the command-line limit.
- [x] Python runner: Windows branches for every shared tool, DESKTOP offered on `win32`, Claude Code stopped with
      `taskkill /t /f` (no POSIX process groups), UTF-8 output decoding. TUI keys: Home/End/Delete/Ctrl keys on
      Windows; mic hint names Windows' setting.
- [x] Dev on Windows: `.gitattributes` (LF), `test:integration` via `vitest --mode integration` (no `VAR=1 cmd`).
- [x] Copy says "your computer" instead of "your Mac" where both apply; permissions panel notes PowerShell asks.
- [x] Checks: worker + CLI unit tests (PowerShell mocked); `mypy --platform win32`. **Not yet run on a real Windows
      PC** — see Next step.

### ✅ Browser capability and job applications (DONE, 2026-10-05, ADR 0014)

- [x] `BROWSER` capability (contracts, Prisma enum, runner capability): Playwright drives the person's Google
      Chrome in a visible window (`~/.dostack/browser` profile), one tab per run. Worker engine
      `capabilities/browser/engine.ts`, runner engine `runner/browser.py` (optional `browser` extra). Both
      evaluate the same `page-script.js` (copy in `runner/page_script.js`, kept identical by tests on both sides).
- [x] Agent tools: `read_resume`, `request_resume` (pauses the run; `kind: "resume"` approval), `open_page`,
      `read_page`, `click` (never a submitting/final button), `upload_resume`, `fill_from_resume` (only values
      found in the resume, never sensitive questions), `fill_with_approval` (one card of answers),
      `submit_form` (always approved; refuses if the form changed since approval). Labels are verified against
      the real page; passwords, CAPTCHAs and LinkedIn/Indeed actions are refused; 25 submissions/day/workspace.
- [x] Resumes: `GET|PUT|DELETE /v1/me/resume` (PDF/DOCX/text ≤ 5 MB, text extracted on upload with
      `unpdf`/`mammoth`, file + text encrypted). Uploading approves the person's pending resume requests and
      resumes those runs; approving one without a resume is 409 `RESUME_REQUIRED`.
- [x] Web: Settings → Account "Resume" panel; approval cards with `kind: "resume"` show "Upload resume".
      CLI: `dostack resume add|show|remove`; the dashboard (`u`), inline flow and plain prompt ask for a file.
- [x] Fixes after the first real run (ADR 0014 amendment): invisible CAPTCHAs no longer stop the agent;
      `submit_form` waits up to 150 s for the person to solve a visible check (before or after the click);
      attach mode opens tabs in the person's own Chrome (remote debugging on, `BROWSER_MODE`); `search_web`
      finds postings through OpenAI web search (job boards only); links show their address; Lever "✱" marks;
      CAPTCHA/widget frames hidden; shortened labels accepted. Verified on a live Lever form (read + fill, no
      submit) and live job search.
- [x] Job runs that apply (ADR 0014, later amendment): BROWSER runs are one step (no invented strategy,
      tracker or outreach steps); `search_web kind: companies` + `find_openings` (live job-board APIs, posting
      age) for fresh roles; graceful wrap-up at limits ("stopped early, say continue"); own browser limits
      (2M tokens, 150 turns, 2 h); stale page reads shortened. Verified live on Skyflow/Pragmatike boards.
- [x] Human writing (ADR 0014, writing amendment): shared writing guide for BROWSER/EMAIL, placeholders refused
      in form values and emails, agents told who they act for, EMAIL can read the resume, approval notes acted on
      (approve with note / "Ask for changes"), notes up to 4,000 characters, full answers on approval cards.
- [x] One approval per application (ADR 0014, final amendment): `fill_fields` is local; `submit_form` asks once,
      with the finished form read from the page (`browser_review`, `Tool.prepare`), sensitive answers under
      "Please check", refuses while required fields are empty; submits are checked against that same read (no
      false "form changed"). Stale references recover by label; suggestion lists pick "Indore, India" →
      "Indore, Madhya Pradesh, India" and never guess between ambiguous ones. `job_applications` remembers
      every sent application: duplicates refused, `past_applications`, find_openings marks ALREADY APPLIED.
      (The earlier runs sent nothing: every submit had been refused by the strict check.)
- [x] Submit outcomes (ADR 0014, outcomes amendment): Sent / Probably sent (form cleared itself) / Not sent,
      recorded accordingly; never a third try at one job in a run; pages read once they stop growing (Ashby);
      re-opened pages pointed out; pay below the person's expectation skipped. NinthMoon (sent 2026-10-04,
      missed by the old check) recorded in `job_applications`.
- [x] Faster discovery: `scan_openings` reads up to 15 company boards in parallel (4 at a time), drops postings older than 45 days and ones already applied to, 5 best per company; board reads cached 5 min; instructions use it after `search_web kind: companies`.
- [x] Notes on an application are applied before sending (ADR 0014, notes amendment): approve with a note → nothing pressed, agent makes the changes, resubmits; sent without asking again when every change is the person's words from the note (`followsNote`), otherwise shown again with "Changed per your note".
- [x] Dropdowns picked from their options (ADR 0014, dropdowns amendment): page-drawn dropdowns recognized and read (react-select value, button listboxes), opened and matched before typing, smarter shared matching (`bestOption`/`best_option`), every option listed when none fits. Real-Chrome test in both engines.
- [x] Tests: real-Chrome job application in both engines (`AGENTOS_BROWSER_TESTS=1`), resume fact checks,
      capability tools, text extraction, resume API integration, web cards/panel, CLI commands and dashboard.

## 4. Current state of the repo / machine

- **Git:** branch `main`, **no commits**; everything is untracked/uncommitted on purpose. Never commit: the
  user reviews and commits themselves.
- **Local `.env`** (git-ignored): generated `BETTER_AUTH_SECRET` and `ENCRYPTION_KEY`, dev test account
  (`DEV_TEST_EMAIL` / `DEV_TEST_PASSWORD`), and **`OPENAI_API_KEY` + `TYPESAFE_API_KEY` that the providers
  currently reject** (OpenAI: "Incorrect API key provided"; TypeSafe: "Cannot authenticate"). They need
  replacing before real runs. `.env` still has an unused `GEMINI_API_KEY` line.
- **Databases:** `dostack` (dev, migrated through `…_runners`), `agentos_test` (API integration),
  `agentos_worker_test` (worker integration). Dev data: users ada.dev / grace.dev, Ada's workspaces, test agents
  and runs from verification, and one revoked "Verification runner". The dev database has the
  `remove_invitations` migration applied.
- **Claude Code on this Mac** refuses headless use ("organization has disabled Claude subscription access…");
  set `ANTHROPIC_API_KEY` in `.env` (passed only to Claude Code) or enable access.
- **`.claude/launch.json`:** `agentos-dev` (`pnpm dev`) and `agentos-dev-no-worker` (everything but the worker).
- **Last verified checks (2026-10-11 after ADR 0017):** `pnpm format:check` (only README.md, which was already
  unformatted), `pnpm lint`, `pnpm typecheck`, `pnpm test` (contracts 88, db 4, web 108, desktop 16, worker 224,
  api 74), `pnpm build`, desktop `test:e2e` (2), `dist:mac:arm64`. Integration tests and the CLI were not rerun (untouched).
- **Earlier verified checks (all passing, 2026-10-04 after ADR 0011):** `pnpm lint`, `pnpm typecheck`, `pnpm test`
  (db 4, contracts 69, worker 84, api 71, web 85), integration (api 80, worker 41), `pnpm build`, `prettier --check .`;
  CLI ruff + format + mypy + pytest (148). A live voice run with a real microphone was not repeated.
- **Previously verified (2026-10-02 after ADR 0010):** `pnpm format:check`, `pnpm lint`,
  `pnpm typecheck`, `pnpm test` (db 4, contracts 61, worker 64, api 71, web 85), `pnpm test:integration`
  (api 79, worker 34), `pnpm build`; CLI ruff + format + mypy --strict + pytest (140); Redocly OpenAPI lint (0 errors).
- **Provider keys (2026-10-02):** `OPENAI_API_KEY` now works (real runs verified). `DEEPGRAM_API_KEY` works for
  streaming but can't mint browser tokens (403 on `/v1/auth/grant`), which is why audio is relayed by the API. Browser-verified at desktop
  and 375px; live run/approval/reject flow and the runner flow verified with a scripted OpenAI-compatible mock.

### How to resume

```bash
docker compose -f infra/compose.yaml up -d --wait   # or: pnpm infra:up  (start Docker Desktop first)
pnpm install
pnpm db:migrate
pnpm dev                                            # web :3000, api :4000, worker
cd cli && uv sync && uv run dostack auth login      # optional CLI check
```

If `pnpm dev` fails with `EADDRINUSE`, a stale dev server is running:
`pkill -f "next dev"; pkill -f "nest start"; pkill -f "turbo run dev"`.

---

## 5. Key decisions (read the ADRs before changing these)

| Topic           | Decision                                                                                                                                            | Where                       |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Foundation      | Prisma pinned 7.10.0 (npm `latest` is an RC); TS 5.9; vitest + unplugin-swc for Nest                                                                | ADR 0001                    |
| Auth            | Better Auth inside NestJS; Better Auth owns identity, **we own tenancy**; CLI = RFC 8628 device flow; tokens are normal revocable sessions          | ADR 0002                    |
| Browser traffic | Next.js rewrites `/v1/*` to the API (same-origin cookies, no CORS)                                                                                  | ADR 0002                    |
| Spec deviations | `/v1/auth/cli/device/start                                                                                                                          | poll`→`/v1/auth/device/code | token`; logout = `/v1/auth/sign-out`; no refresh endpoint (sessions renew on use) | `specs/openapi.yaml` |
| Security        | Better Auth's list/revoke-session routes disabled (they need raw tokens in the browser); `/v1/me/sessions` by id instead                            | `docs/security.md`          |
| UI              | Apple/iOS-inspired design language, `motion` springs; supersedes spec §10A visual direction                                                         | ADR 0003                    |
| UI refresh      | Light + dark tokens, one motion system (`theme/motion.ts`), adaptive pointer, ⌘K palette                                                            | ADR 0007                    |
| Agents          | Versioned snapshots (instructions + JSONB config); strict shared zod schema; static catalogs; PATCH replaces config; archive not delete             | ADR 0004                    |
| Latency         | Deterministic fast path for clear desktop commands; plan only across acting capabilities; streamed tool calls start early                           | ADR 0011                    |
| Windows         | DESKTOP variant per platform (tools follow the runner's platform); one shared `windows.ps1`; PowerShell always asks                                 |
| Mac app         | Electron shell around the web app (server URL configurable); voice notch = web page `/notch` in a non-activating panel; `.dmg` via electron-builder | ADR 0017                    | ADR 0015                                                                          |

## 6. Known gaps / backlog

- Provider keys in `.env` are rejected (see §4); real model runs are untested until they're replaced. The model
  default `OPENAI_MODEL=gpt-5` and the System One request format follow the providers' docs but haven't been
  exercised with a working key.
- Email is dev-mailbox only; production needs a real transport behind `MailService`.
- CSP allows inline scripts/styles (no nonces). Runner tokens don't expire (revoke unused ones).
- Desktop capability covers Notes, Reminders, opening apps, and approved AppleScript; no screenshot/click
  computer-use yet (deliberately: the user chose app automation first).
- Windows desktop (ADR 0015) is unit-tested with PowerShell mocked only; no Notes/Reminders equivalent on Windows.
  With a Mac and a Windows runner online at once, either may claim an action (platform tools then fail clearly).
- TS API client is still hand-mirrored (zod + pydantic + OpenAPI), not generated.
- The CI workflow has never run on GitHub (no remote yet). gitleaks would have flagged the keys that were pasted
  into `.env.example` (removed on 2026-10-02; rotate them).

## 7. Next step

- After ADR 0017: `pnpm --filter @agentos/desktop start` (with `pnpm dev` running), sign in, then press ⌃⌥⌘D
  in another app and say "Desktop agent, open Notes". Check the notch sits on the hardware notch, the app
  you were in keeps focus, clicks beside the notch reach the app below, and Approve/Open work. Then install
  `release/DoStack-0.1.0-arm64.dmg` (System Settings › Privacy & Security › Open Anyway, since it's ad hoc).
  To ship: a Developer ID + notarization, a hosted DoStack for `DOSTACK_APP_URL`, then auto-update.

- After ADR 0016: run `cd cli && uv run dostack hotkey`, press ⌃⌥⌘D in any app and say "Desktop agent,
  open Notes", then just "play some music" (jev picks the agent). Check the panel appears at the top, your app
  keeps focus, and pressing again stops listening. Then continue with local triggers (#9).

- After ADR 0015: on a Windows 10/11 PC, `uv run dostack runner register` + `runner start`, then try "open
  Notepad", "set the volume to 30%", "open youtube.com in Edge", "create a folder demo on my desktop and open
  it in VS Code", and an approved `run_powershell`. Also run `cd cli && uv run pytest` there (the Windows-only
  tests skip on a Mac).

- After ADR 0011: say "create a folder called demo on my desktop, open it in VS Code and add an index.html"
  with the worker running, then `pnpm --filter @agentos/worker latency --since <today>` to see real
  speech-ended → first-action numbers (only the worker side has been measured so far).

0. Try voice with a real microphone: in Chrome (Agents → Run → "Say it") or the terminal (`dostack voice`; macOS
   asks to allow the terminal app's microphone the first time), e.g. "open Chrome and play Galat Karam,
   it's my favourite song", then later "play my favourite song on YouTube" (uses the Desktop agent).
1. Replace `OPENAI_API_KEY` and `TYPESAFE_API_KEY` in `.env` with working keys, restart `pnpm dev`, and confirm
   both show **Working** on the Integrations page. Then try a General agent run, a Desktop run (approve a note),
   a PR review (connect GitHub first), and a coding run (needs Claude Code headless access).
2. Review the UI refresh (ADR 0007) in both appearances and with the adaptive pointer, then review and commit
   the changes (the user does this). The product owner said "other things" come next, after the UI.
3. Optional follow-ups: real email provider, CSP nonces, generated TS client, computer-use for arbitrary apps.

## 8. Working agreement (from the spec, §15)

Work one phase at a time. State the plan, then build a real vertical slice (no fake data or pretend success). Write
tests and run lint, typecheck, test, integration and build. Verify UI in the browser (desktop and 375px, console clean).
Update docs, OpenAPI and **this file**. Report exact results and known gaps. Ask the user only when a decision blocks
correct implementation.
