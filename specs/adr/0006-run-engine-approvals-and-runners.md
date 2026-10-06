# ADR 0006: Run engine, approvals, capabilities, and local runners

- Status: accepted
- Date: 2026-10-02

## Context

Phases 3–7 turn agent definitions (ADR 0005) into work: durable runs, parallel
steps, human approval of outward actions, GitHub and Claude Code
capabilities, and execution on the user's own machine. This records the
decisions that shape that runtime.

## Decisions

1. **Shared data package.** Prisma's schema, migrations, generated client, and
   small helpers (`appendRunEvent`, `lockRun`, `addRunUsage`, `encryptSecret`)
   live in `packages/db` (`@agentos/db`), used by both the API and the worker.
2. **Queue carries ids only.** The API creates a run (idempotent per
   workspace + key, recording `agentId` + `version`) and enqueues its id on
   BullMQ. Workers take a per-run Redis lock and a per-workspace slot
   (`WORKSPACE_MAX_ACTIVE_RUNS`), so a run never executes twice and one
   workspace can't occupy every worker.
3. **Resumable steps.** Each task's model transcript lives in `Task.state` and
   is saved after every model turn and tool result. Re-queuing a run (after an
   approval, a crash, or a lost job found by the sweeper) continues where it
   stopped.
4. **Routing and planning.** jev answers "which capability?" (`choice`) and
   "does this need several steps?" (`noul`). Multi-step objectives get an
   OpenAI-planned DAG (validated: unique keys, known capabilities, no cycles,
   at most 8 steps). Ready steps run in parallel; dependents of failed steps
   are skipped. If jev is missing or failing, OpenAI routes and a warning is
   logged on the run.
5. **Approval gate.** Tools declare `read` or `outward`. Outward calls create
   an `ApprovalRequest` showing the exact action and park the run
   (`WAITING_FOR_APPROVAL`, active-time budget preserved in `remainingMs`).
   The worker parking and the API resolving both take the run row lock first,
   so a decision can never be lost between them. Approved outward actions run
   at most once: an `executing` marker in task state stops a crash from
   repeating them.
6. **Events.** Every change is a `RunEvent` with a gap-free per-run sequence.
   Redis pub/sub only wakes subscribers; the SSE endpoint replays from the
   database by `afterSequence` / `Last-Event-ID`, so a dropped message is
   harmless.
7. **Capabilities.** GENERAL (model only), DESKTOP (AppleScript with values as
   argv), GITHUB (workspace token, encrypted at rest; reviews and comments are
   outward), CLAUDE_CODE (DoStack prompts Claude Code headlessly, streams its
   progress, and reviews the diff with jev; folder allowlist; DoStack secrets
   stripped from its environment).
8. **Local runners.** A runner is registered per workspace with its own token
   (stored hashed; shown once). It connects outbound only: heartbeat,
   long-poll claim (`FOR UPDATE SKIP LOCKED`), progress, result. The worker
   dispatches DESKTOP / CLAUDE_CODE tool calls to an online runner after any
   approval; otherwise it executes locally only when `WORKER_LOCAL_EXECUTION`
   allows (default: on outside production). Revocation takes effect on the
   runner's next request and hands claimed work back.
9. **Guards.** Per-run active-time limit, OpenAI token budget, step limit,
   approval TTL, run-creation rate limit (Redis), Redis-backed auth rate
   limits, and retention of verbose events.
10. **Honest provider status.** Workers report whether each provider key is
    missing, unchecked, working, or rejected (from a free startup check and
    real calls), and the Integrations page shows that instead of "configured".

## Consequences

- Desktop and coding work need either a worker on the user's Mac (development)
  or a runner there (hosted).
- Adding a capability means a `CapabilityDefinition` (tools with effects and
  approval descriptions) and, for local work, runner tool implementations in
  the Python CLI.
- Only OpenAI-compatible chat endpoints are supported (`OPENAI_BASE_URL`); jev
  stays the decision model.
