# CLAUDE.md

DoStack: an AI-agent orchestration platform. **`IMPLEMENTATION_SPEC.md` is the source of truth**. Read the relevant
section before starting a phase.

**Naming.** The product is **DoStack** (formerly AgentOS) and the CLI command is `dostack`. Internal identifiers keep
`agentos` on purpose (`@agentos/*` packages, the `agentos_cli` module, cookie prefix, Redis keys, `AGENTOS_*` env vars,
database names): renaming them would sign everyone out and break existing setups. Never show "AgentOS" to users.
The logo is `components/layout/ProductMark.tsx` (+ `app/icon.svg`): a monochrome check over two stacked lines and a
lowercase "dostack" wordmark, in the text color. Keep it subtle: no gradients, tiles or brand colors.

**Starting a new conversation? Read `PROGRESS.md` first.** It holds the phase checklist, current repo state, how to
resume, and the exact next step. Update it (tick boxes, "Current state", "Next step") at the end of every phase.

## Phase status

- [x] Phase 0: Repository foundation
- [x] Phase 1: Auth and workspaces (Better Auth; ADR 0002)
- [x] UI redesign: Apple/iOS-inspired design system (ADR 0003)
- [x] Phase 2: Agents (ADR 0004, simplified by ADR 0005: agents are name + description)
- [x] Phase 3: Durable runs (queue, worker engine, events, SSE, run inspector, CLI)
- [x] Phase 4: Claude Code supervision
- [x] Phase 5: Task graphs (planner, parallel steps, workspace concurrency)
- [x] Phase 6: Approvals inbox, GitHub integration, audit log, email, rate limits, budgets, retention, CSP
- [x] Phase 7: Local runners (ADR 0006)
- [x] UI refresh: dark mode, one motion system, adaptive pointer, ⌘K palette (ADR 0007)
- [x] Memory, interrupts and voice commands (ADR 0010)
- [x] Low-latency voice to action: fast path, streamed early actions, latency reports (ADR 0011)
- [x] jev for bounded decisions: thinking tiers, PR finding and triage, advisory verification (ADR 0012)
- [x] Google Calendar + Gmail integrations: OAuth (PKCE) in the API, CALENDAR / EMAIL capabilities (ADR 0013)
- [x] Browser capability and job applications: Playwright + resumes, approval of answers and submits (ADR 0014)
- [x] Windows desktop: PowerShell variant of DESKTOP, tools follow the runner's platform (ADR 0015)
- [x] Voice shortcut: `dostack hotkey` + web shortcut, address agents by name, jev picks otherwise (ADR 0016)
- [x] DoStack for Mac: Electron app (`apps/desktop`), `.dmg`, voice notch (ADR 0017). Windows app comes later.

Work one phase at a time. A phase is done only when its acceptance criteria are met and checks have actually run.

## Layout

- `packages/db`: Prisma schema, migrations, generated client (git-ignored `src/generated`), and shared helpers
  (`appendRunEvent`, `lockRun`, `addRunUsage`, `encryptSecret`). API and worker both import `@agentos/db`.
- `apps/api`: NestJS. Modules in `src/modules/*` (agents, runs, approvals, integrations, runners, platform, audit,
  mail), infra in `src/infrastructure/*`.
- `apps/worker`: Nest standalone context (no HTTP). BullMQ consumer, `runs/` (engine, executor, planner, sweeper,
  locks) and `capabilities/` (general, desktop, github, claude-code, runner dispatch). Long-running work goes here.
- `apps/web`: Next.js App Router + Chakra v3. Theme tokens are in `src/theme`. Feature code lives in `src/features/<x>/{api,components}`.
- `apps/desktop`: DoStack for Mac (Electron, ADR 0017). Main process in `src/main`, the bridge in `src/preload`;
  esbuild bundles both (`scripts/build.mjs`). The notch UI is the web page `/notch` (`features/voice/notch`).
- `cli`: Python (uv, Typer, httpx, Rich, pydantic). API client only, never direct DB access. `runner/` holds the
  local runner (tools mirror the worker's desktop/Claude Code tools).
- `packages/contracts`: zod schemas shared across apps. Mirror any change in `specs/openapi.yaml` and the CLI models.

## Commands

```bash
pnpm infra:up                 # postgres + redis (docker compose)
pnpm db:migrate               # apply Prisma migrations (packages/db)
pnpm dev                      # all TS apps
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm test:integration         # needs infra:up
pnpm format                   # prettier
cd cli && uv run ruff check . && uv run mypy src tests && uv run pytest
```

## Rules that bite

- Nest DI: never `import type` / `import { type X }` for classes injected by constructor. Use `@Inject(TOKEN)` for
  symbols and interfaces.
- Config: validate env with zod at startup. Error messages may name variables but must never echo their values.
- Never log or return secrets or driver error messages. Health checks expose only `unreachable` / `timed out`.
- API errors always use the `ApiError` envelope (`common/filters/all-exceptions.filter.ts`).
- Treat API responses, model output, and tool output as untrusted: validate with a schema before use (web and CLI already do).
- Web: in the App Router, don't pass component functions (e.g. Lucide icons) as props from Server to Client components.
  Use `<Box asChild><Icon/></Box>`. Grid tracks that hold truncated text need `minmax(0, …)`.
- No decorative or fake UI: unfinished nav items render disabled with the phase they arrive in.
- Prisma is pinned to 7.10.0 (npm `latest` is an RC). Prisma 7 needs `@prisma/adapter-pg` and `prisma.config.ts`.
- Auth: every route requires a session unless `@Public()`. Workspace routes use `WorkspaceAccessGuard` (+ `@RequireRole`)
  and must return 404 for non-members. Never return session tokens; never re-enable Better Auth's list/revoke-session routes.
- Better Auth is ESM-only; the API is CJS with `module: NodeNext` and relies on Node's `require(esm)` (Node ≥ 22.12).
- Better Auth tables must keep its exact field names. Re-run integration tests after upgrading it.
- Integration tests use `<db>_test` and truncate it, so never point them at a real database.
- New list endpoints use `pageQuerySchema` + `toPage` (keyset cursor on createdAt,id). Lists with a selectable
  sort use `encodeSortCursor`/`decodeSortCursor` (cursor embeds the sort).
- Agents are a name + description only (ADR 0005). Don't add per-agent model/tool/limit settings to the UI.
  The runtime is OpenAI + jev (TypeSafe System One, `TYPESAFE_API_KEY`) with built-in capabilities (desktop,
  GitHub, Claude Code); DoStack never writes code itself. Only `outward` actions need approval; `local` ones run
  right away (ADR 0008).
- Don't rely on `AnimatePresence mode="wait"` for content swaps: exits stall when the tab is hidden.
- Runs: every status change goes through `RunStore.transition` (validated by `canTransitionRun`) and writes an
  event. Anything that parks or resumes a run must take `lockRun` first. Never execute an `outward` tool without an
  APPROVED `ApprovalRequest`; new tools must declare `effect` (`read` | `local` | `outward`, ADR 0008) and a
  `describe()` that shows the exact action. Anything that deletes, overwrites, sends, posts or runs code is `outward`, except Google Calendar actions
  (owner's call, ADR 0013: they run at once, guarded by title/organizer checks).
  Only `run_applescript` is `ownerCanTrust` (skips approval when the workspace owner enables "Run Mac scripts without
  asking"); never mark GitHub posts, Claude Code or `run_powershell` that way. Tool results must say what actually happened.
- Desktop file tools (ADR 0017): `list_folder` / `find_files` / `read_file` are `read` (home folder only, never
  hidden folders, ~/Library, ~/AppData, keys or passwords); deleting is only `move_to_trash` (`outward`, lists
  every item, Trash not rm, never a top-level folder). Never delete through scripts. `take_screenshot` is
  `local` (new PNG in home, never overwrites) and checks Screen Recording first, naming the app to allow.
- Desktop and Claude Code tools must exist in both the worker (`capabilities/`) and the Python runner
  (`cli/src/agentos_cli/runner/tools.py`); keep names in `RUNNER_TOOLS` (contracts) in sync.
- Windows (ADR 0015): DESKTOP has a Mac and a Windows variant (`desktopCapabilityFor`); always resolve it with
  `resolveCapability` (the online runner's platform, else the worker's) before reading `tools`/`instructions`.
  Shared tools keep one name on both. Every Windows action lives in `capabilities/desktop/windows.ps1`, copied
  byte-for-byte to `cli/src/agentos_cli/runner/windows.ps1` (tests compare them); values reach it only as
  `DOSTACK_ARG_n` environment variables, never in the script. `run_powershell` is never `ownerCanTrust`.
  Use `sys.platform == "win32"` (not `os.name`) in the CLI so mypy checks both; run
  `uv run mypy --platform win32 src tests` after platform code. Child processes: no `detached` on Windows,
  stop trees with `taskkill /t /f`; only real `.exe`s get arguments (never `.cmd`/`.bat`).
- Never pass DoStack secrets to child processes (use `childEnv`). Never print provider/runner/GitHub tokens.
- Integration tests: API uses `<db>_test`, worker `<db>_worker_test`; API test queue prefix is `agentos-test`.
- Visually check UI changes in the browser (desktop and 375px mobile) and confirm the console has no errors.
- Design language is Apple-inspired (ADR 0003, ADR 0007). Use semantic tokens (`canvas`, `surface`, `fill`, `separator`, `accent`,
  `status.*`), `Panel` + `GroupedList`/`GroupedRow` for lists, `IconTile`/`MonogramTile`/`Avatar`, `EmptyState`, and the button
  variants (`solid` glossy primary, `outline` glossy secondary, `ghost`). No raw hex in feature code.
- Icons are monochrome (product owner's call): bare line icons in the sidebar; elsewhere `IconTile`/`MonogramTile`, a
  thin bordered square with no fill or color. No solid/gradient colored tiles, badges or brand colors; color is only
  for status (`status.*`) and the accent.
- Light and dark: every new semantic token needs both values (`role(light, dark)` in `theme/tokens.ts`). Check UI changes
  in both appearances. Theme state lives in `components/theme/color-mode.tsx`; never read `localStorage` for it directly.
- Motion: timing comes only from `theme/motion.ts`. Hover/press feedback spreads a preset from `theme/interactions.ts`
  (`pressable`, `liftable`, `rowHoverable`, `focusRing`); things that move use `springs.*` or `components/motion/variants`
  (`blurIn`, `rowIn`, `rowExit`, `swap`, `stagger`, `entranceInitial`). Don't hand-write spring constants. Never start
  SSR'd content at opacity 0 (use `entranceInitial` or CSS keyframes). Keep durations short and respect reduced motion.
- Clickable cards: `interactiveCard` + `onPointerMove={trackSpotlight}`; clickable rows: `GroupedRow interactive` +
  `RowChevron`. Spreading two presets that both set `_hover` drops one: merge them (see `interactiveCard`).
- Adaptive pointer (`components/cursor`) is always on for mouse/trackpad users; there is deliberately no setting to turn it
  off. Mark custom clickable elements `data-cursor="target"`, or `data-cursor="native"` where the system cursor must show.
- Users never see how agents are built (ADR 0009): run events leave the API only through `toPublicEvent`
  (`apps/api/src/modules/runs/public-events.ts`); approval details only through `publicApprovalDetails`; free text
  through `redactInternals`. Never return tool names, arguments, model/provider names, routing, checks or token usage.
  Tool `describe()` summaries are what people read: plain language, say where/what ("Open youtube.com").
- Users never see our plumbing (product owner's call): no system/health status, workers, model providers (OpenAI,
  jev) or runners in the web app. Integrations shows only services users connect (GitHub, each on its own
  `/integrations/<name>` setup page). Health stays in `dostack health` and `/v1/health` for developers.
- CLI interactive UI lives in `cli/src/agentos_cli/tui` (Rich). Only use it when `tui_supported()`; keep a plain
  path for pipes/CI. Render API-provided text as `rich.text.Text`, never markup. Don't restart a stopped `Live`.
- The CLI's everyday entry is `dostack do` (bare `dostack` in a terminal opens it): pick workspace/agent, give a task,
  watch live, approve inline. `dostack runner` is advanced and hidden from `--help`.
- No email verification and no email invitations (product owner's call): people sign up, then an owner/admin adds them
  by email. Don't reintroduce verification emails, invitation flows, or a workspace usage summary.
- Memory is internal (ADR 0010, product owner's call): never return `AgentMemory` from the API, show it in the web
  app/CLI, or put it in public events. Only the person's own words (objective + their run messages) may become
  memories, never tool output or summaries; recall/learn only through `AgentMemoryService` (`apps/worker/src/memory`).
- Interrupts are `RunMessage`s: executors hand them to the model between turns (never between a tool call and its
  result), and a run must never finish with an undelivered one (finish guard + follow-up step). Anything that adds
  a message takes `lockRun` and publishes `runControlChannel` so the worker reacts at once.
- Voice recognition stays on the server (`apps/api/src/modules/voice`): no provider key, name or metadata reaches the
  browser; the socket keeps its session + Origin checks and limits. The web keeps one session in `VoiceProvider`;
  the CLI's `agentos_cli/voice` mirrors the contracts' phrase rules (keep `phrases.py` and `voice.ts` in sync) and
  must always release the microphone when the dashboard exits.
- Tool schemas are sent to OpenAI as JSON Schema: never `.regex()` with Unicode classes (`\p{L}`); OpenAI rejects
  the whole request. Use `.refine()` (a desktop capability test guards this).
- Voice shortcut (ADR 0016): `addressedAgent` (contracts `voice.ts`) and `addressed_agent` (CLI `phrases.py`)
  must agree; both run `packages/contracts/fixtures/addressed-agent.json`, so add new cases there. A request
  that names no agent goes to `POST /workspaces/:id/runs` (`pickAgent`); the worker's jev routing request
  picks the agent (never an extra round trip). `dostack hotkey` registers the shortcut with Carbon /
  `RegisterHotKey` (never anything that needs Accessibility or Input Monitoring permission). Its panel is
  native on a Mac (`hotkey/panel_mac.py`, PyObjC/AppKit: Liquid Glass on macOS 26+, a non-activating panel,
  SF Pro + SF Symbols, follows light/dark; check both by hand after changes) and a Windows 11-style Tk flyout
  on Windows (`panel_tk.py`, `FocusKeeper` hands focus back). Color only for status; always release the mic.
- Voice starts a run only with the whole request (`PhraseBatcher`), steers a live run at once, and continues a
  finished one via `followUpOf`. Agents must act with sensible defaults rather than reply with questions.
- Latency (ADR 0011): the fast path (`runs/fast-path.ts`) only claims a request when _every_ clause is a known
  pattern with clear arguments; never guess, return null. Its calls and early (streamed) calls go through
  `TaskExecutor` like model calls. Only read/local calls start early, in order; never start an outward one
  early. Measure before and after with `pnpm --filter @agentos/worker latency`.
- jev does desktop tool calling (`runs/jev-actions.ts`); OpenAI only writes content, reviews PRs and codes
  (owner's call). jev only _chooses_: values come from spans of the person's words or fixed lists, never
  generated; keep one judgment per question, gate on confidence, and send anything unsure, destructive or
  date-based to the OpenAI tool loop. Its questions ride in the routing request (no extra round trip).
- jev patterns (ADR 0012): facts to code, judgments to jev, generation to OpenAI. jev's answers advise and
  never block (verification runs after finishing). Thinking tiers live in `runs/tiers.ts`; GitHub/Claude Code
  never run on the quick tier. Repo matching and PR triage live in `capabilities/github/jev-github.ts`.
- Google (ADR 0013): OAuth only in the API (`integrations/google.client.ts`); the client secret and refresh
  tokens never reach the browser or logs. Each Google service has its own scopes and page. Sending email
  is `outward`; reading, drafts and every calendar action (invites, moves, cancels) aren't (owner's call).
- Browser (ADR 0014): `page-script.js` is the single source of what the engines read and refuse; change it in
  the worker and copy it byte-for-byte to `cli/src/agentos_cli/runner/page_script.js` (tests compare them), and
  mirror engine changes in `engine.ts` and `browser.py`. Filling is local (nothing leaves until submit); the
  person approves once per application, in `submit_form` (always `outward`, never `ownerCanTrust`), whose
  approval is built by `prepare` from the form as read on the page, refused while required fields are empty or
  for a job already in `job_applications`, and checked against what was approved before pressing the button. Never type passwords, solve or bypass CAPTCHAs (the person solves them; `submit_form`
  waits), disguise the automation, or act on LinkedIn/Indeed. Invisible anti-bot checks are no reason to stop.
  Find pages with `search_web` (OpenAI web search), not search engines in the browser; check openings live
  with `find_openings` (job boards' public APIs, fixed hosts only). BROWSER runs are never planned into steps.
  Anything written as the person follows `capabilities/writing.ts` (placeholders are refused in schemas; no
  invented claims). Approval notes always reach the agent. Attach mode uses the person's own Chrome: close only
  DoStack's tabs, never that browser. Resumes are personal: encrypted, never in events, memory or logs; the
  file reaches a runner only inside an action that is scrubbed afterwards (`dispatchToRunner(..., scrub)`).
- Follow-ups (`previousRun`) must never mix requests: same agent, recent, and judged a continuation by jev
  (`continues_previous`); otherwise drop `run.previous` before planning and prompting. Never show planner
  step keys to people (number the steps).
- DoStack for Mac (ADR 0017): the app shows the web app; desktop-only behavior goes through
  `desktopBridge()` (`lib/desktop.ts`) and must do nothing in a browser. Pages talk to the main process only
  over `DESKTOP_CHANNELS` (contracts `desktop-bridge.ts`, zod-free so the preload stays tiny); the main
  process checks each sender (main window, notch, or connect screen) and validates payloads (contracts
  `desktop.ts`). Keep the Electron security settings (context isolation, sandbox, fuses, origin-checked
  permissions: microphone audio-only, nothing else), and never give pages Node or new windows. Window chrome
  CSS keys off `html[data-desktop="mac"]` (set by the theme script from the user agent before first paint).
  The notch reuses `VoiceController`; its own rules live in `NotchController`. While open it always listens
  and is one flow (`continuous` targets): later speech steers or **continues** the session's run (message
  with `continue: true`: SUCCEEDED/FAILED → QUEUED, the worker adds a follow-up step) instead of starting
  new runs; only "stop" or naming another agent starts one. Cancelled/timed-out runs never move again.
  The shortcut is held to talk (ADR 0017 amendment): `native/hotkey.swift` (Carbon, exclusive, no extra
  permissions) reports `down`/`up` → `NotchController.press/release` (≥ 350 ms held = push-to-talk; a tap =
  hands-free). Audio passes the Silero VAD gate (`features/voice/vad`); a gate failure must send everything,
  never drop speech. Keep `hotkey.swift`'s output words and `HeldHotkey` in sync. Electron is pinned; Playwright's Electron launcher stalls with it, so end-to-end tests use
  `apps/desktop/test/cdp.ts`. A `.dmg` for people needs a Developer ID + notarization (ad hoc is for testing).
- Chakra slot-recipe overrides must use the full anatomy (`@chakra-ui/react/anatomy`), or unlisted slots lose styles.
- Don't reuse SVG `<defs>` ids in components rendered more than once (a hidden copy breaks the others). Use CSS gradients.
