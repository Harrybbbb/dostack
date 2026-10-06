# ADR 0011: Act on a request as soon as it is understood

- Status: accepted
- Date: 2026-10-04

## Context

Spoken requests felt slow. The run event log of 79 earlier runs showed where the time went (p50 from the
run's creation to its first action: **25.0 s** for spoken runs, 11.9 s for typed ones routed by jev):

1. jev routing (~0.6 s) always ran first.
2. jev's "multi-step" judgment then triggered an OpenAI planning call (7–12 s), even for requests that
   only need the Mac ("create a folder, open it in VS Code, add an index.html"). The plan was then merged
   back into one step, because only plans that span capabilities are kept. Twice the planner also added a
   "confirm preferences" step that cost another 6–12 s.
3. The step's first model turn was not streamed: no action started until the whole reply was written.
4. In the client, a request started 1.2 s after the last phrase (plus 300 ms of recognizer endpointing).

## Decisions

- **A deterministic fast path** (`apps/worker/src/runs/fast-path.ts`). A request is handled without any
  model call only when every clause of it matches a known pattern with clear arguments. The patterns are:
  open a known app, create a folder with a name and a place, create a file with an extension, and open
  "it" in a known app. Anything else (an unknown app, a missing place, "it" with nothing to refer to, a
  follow-up to an earlier run) takes the normal path. The calls become the step's first turn and go
  through the task executor like any model-made call, so validation, path rules, approvals, the crash
  marker and events are unchanged. If every call succeeds, the step finishes from the tool results and the
  jev review is skipped (nothing to judge). If any call fails, the model takes over with the results in
  front of it.
- **Plan only across acting capabilities.** The planner runs only when at least two capabilities other
  than GENERAL are available and jev says the request needs more than one of them. The jev question now
  asks exactly that, and the planner is told never to add a step that only asks or confirms.
- **Streamed tool calls start early** (`StreamedReply` in `openai-model.ts`, `earlyTurn` in
  `task-executor.ts`). A tool call is announced once its arguments are complete, which is when the next
  call starts or the stream ends; a stream that breaks off never announces its half-written last call.
  Calls with `read` or `local` effects and acceptable arguments run at once, one at a time, in the model's
  order. The first call that can't run early (an `outward` action, an unknown tool, bad arguments) stops
  early starts for the rest of the turn. Repeated ids are ignored.
- **Order and failure within a turn.** After a call that failed (or was rejected, or may have run before a
  restart), the turn's later calls are not run ("Not done: an earlier action … didn't succeed"). After a
  call that waits for approval, later non-outward calls wait too. Resuming handles the latest assistant
  turn's unanswered calls, not just a turn that ends the transcript. Previously, a crash or park in the
  middle of a turn could leave a call without a result.
- **Client pause adapts.** A request that already ends like a finished sentence (and not on "and",
  "called", …) starts after 0.7 s instead of 1.2 s (`soundsComplete`, mirrored in the CLI). Interim words
  are never acted on; anything said after a run has started steers that run.
- **Measured, not assumed.** The worker records stage offsets (picked, routed, planned, first model
  request, first tool call, first action validated/started/finished, stopped) and the duration of each
  model request and action, in an internal `run.latency` event and the worker log. Spoken requests send
  `timing` (time since listening began and since speech ended) with the run, kept only in the internal
  `run.created` payload. `pnpm --filter @agentos/worker latency` reports p50/p95. An opt-in benchmark
  (`AGENTOS_BENCH=1`, `test/latency.bench.spec.ts`) uses the real models with tools that only pretend.

- **A fast model for desktop steps** (`OPENAI_ACTION_MODEL`, default gpt-4.1; the main model behind a
  custom `OPENAI_BASE_URL`). This follows Browser Use's jev-ultrafast: leave decisions to fast structured
  calls and generate text with a small non-reasoning model, not a reasoning model on every step. The
  library itself is a Python browser agent and wasn't adopted. Opening apps and creating files and notes
  don't need gpt-5's reasoning. GENERAL answers, GitHub, Claude Code, planning, summaries and memory keep
  `OPENAI_MODEL`. If the fast model fails before it has announced any action, the request is repeated on
  the main model; after that it isn't, so nothing can run twice. Desktop steps are also told to call the
  actions they already know in one turn. Measured with the same tasks (n=3 each, all correct):

  | Desktop request on the model path    | gpt-5 low      | gpt-5 minimal  | gpt-4.1-mini  | gpt-4.1       |
  | ------------------------------------ | -------------- | -------------- | ------------- | ------------- |
  | several actions: first action / done | 3.0 s / 12.9 s | 1.9 s / 10.3 s | 1.9 s / 4.8 s | 1.5 s / 5.2 s |
  | one action (a note): first / done    | 2.9 s / 4.6 s  | 2.1 s / 3.6 s  | 1.4 s / 3.1 s | 1.5 s / 3.0 s |

  With the default split (gpt-5 + gpt-4.1 for desktop steps, batched calls): several actions 1.4 s / 5.4 s,
  one action 1.6 s / 3.1 s.

- **jev chooses desktop actions; OpenAI only writes** (product owner's call, `runs/jev-actions.ts`). This
  follows TypeSafe's function-calling and pre-parsed value extraction recipes. Code splits the request into
  parts and finds candidate spans of the person's own words. The same jev request that routes the run then
  also asks, for each part and in parallel: which action, which app (from the apps installed here plus
  common ones), which place, which span is the name, the thing to play, the website or the title, whether
  "it" means something made earlier, and whether content has to be written. jev never invents a value: it
  only picks spans or options, and code assembles and checks the calls. If jev is at least 0.75 sure of
  every action and 0.6 sure of every argument, the calls become the step's first turn, as on the fast
  path. OpenAI writes only the content an action needs (a note's text, a file's contents) as JSON.
  Everything else goes to the OpenAI tool loop: an unsure part, "other" (questions, PR review, code,
  deleting, email), reminders with a time (jev reads dates as text), and follow-ups. In 15 live
  phrasings jev was right every time, including what it correctly declined. Live, with pretend tools:
  YouTube, a website, and folder + Finder start their first action at p50 0.41–0.45 s and finish in
  0.51–0.60 s, with no OpenAI call. A note it had to write starts at 1.39 s and is done at 1.46 s.

- **Follow-ups never mix two requests** (found live: a PR review was planned together with an earlier
  "write an implementation MD" request from another agent). A request continues a previous run only if
  three things hold. It comes from the same agent. It comes within the follow-up window (3 minutes in the
  clients, 10 in the worker). And jev judges it a continuation: the `continues_previous` question, asked in
  the same routing request. That pair scored 0.10, while "call it portfolio" scored 0.94. Otherwise the
  earlier request is dropped from the plan and the prompts. A real follow-up passes it to the planner as
  context only ("already handled, plan no steps for it"). A command that the fast path or jev understands
  completely runs on its own, even right after another run.
- **Volume** (`set_volume`, local): set a percent, louder/quieter, mute/unmute. The result reports the real
  level afterwards. The same script runs in the worker and the runner, and a test keeps the two in sync. jev
  handles it as an action, choosing among the percents that code finds in the words.
- The Steps panel numbers steps ("1.", "after step 1") instead of showing the planner's internal keys.

## Consequences

- With real models and pretend tools: fast-path requests start their first action at p50 70 ms (p95 99 ms)
  after the run is created. A several-action desktop request on the model path starts at p50 2.7 s,
  against 9–15 s when the planner ran.
- The fast path's vocabulary is deliberately small; extending it means adding patterns and tests, never
  guessing. The deterministic path does not use the agent's description or memory.
- `stream_options.include_usage` is sent when streaming; an OpenAI-compatible server that rejects it would
  need a non-streaming fallback.
