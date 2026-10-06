# Architecture (current state)

The target architecture is in `IMPLEMENTATION_SPEC.md` §3. This page describes
only what exists today.

```text
 Browser ──▶ apps/web (Next.js :3000) ── rewrites /v1/* ──▶ apps/api (NestJS :4000) ──▶ PostgreSQL ◀── apps/worker
              proxy.ts: cookie check                         ├─ /v1/auth/*      Better Auth         ▲        │ BullMQ consumer,
                                                             ├─ /v1/workspaces  tenancy, agents,    │        │ run engine,
 agentos CLI ── Bearer (session) ────────────────────────────┤                  runs, approvals,    │        │ OpenAI + jev,
                                                             │                  integrations, audit │        │ capabilities
 dostack runner ── Bearer (runner token, outbound only) ─────┼─ /v1/runner/*    claim / results ────┘        │
                                                             └─ SSE /runs/:id/stream ◀── Redis pub/sub ◀────┘
```

The schema, migrations, and generated Prisma client are in `packages/db`
(`@agentos/db`), shared by the API and the worker.

## Request path

1. **Browser → web.** Next.js `proxy.ts` redirects to `/sign-in` when no
   session cookie is present. This is an optimistic check; the API is the
   authority.
2. **Web → API.** `/v1/*` is rewritten to `API_INTERNAL_URL`, so cookies are
   first-party and there is no CORS.
3. **API pipeline.** Client-IP normalization (`TRUSTED_PROXIES`) → helmet →
   Better Auth handler for `/v1/auth/*` → JSON body parser → global
   `SessionGuard` (cookie or bearer; CSRF origin check for cookie writes) →
   `WorkspaceAccessGuard` on `:workspaceId` routes → controller → zod
   validation pipe → service → Prisma.
4. **Errors** are `{ "error": { code, message, requestId, details? } }`.
   Unexpected exceptions are logged and returned as a generic
   `INTERNAL_ERROR`.

## CLI login (RFC 8628)

```text
dostack auth login ─POST /v1/auth/device/code─▶ API   (user_code ABCD1234, verification_uri)
        │ opens http://localhost:3000/device?user_code=ABCD1234
        │                    user (signed in) ─GET /device, POST /device/approve─▶ API
        └─poll POST /v1/auth/device/token (every 5s, slow_down +5s)─▶ access_token
          stored in OS keychain → Authorization: Bearer on every request
```

The token is a normal session. It shows up as "DoStack CLI" (by user agent)
in Settings → Signed-in devices and can be revoked there.

## Health and workers

`GET /v1/health` runs `SELECT 1`, pings Redis, and counts worker heartbeat keys
(`agentos:workers:<id>`, 30s TTL, refreshed every 10s). Failures report only
`unreachable` / `timed out`.

## Data model

Auth tables (`users`, `sessions`, `accounts`, `verifications`,
`device_codes`) follow Better Auth's schema. Tenancy tables (`workspaces`,
`workspace_members` with `OWNER`/`ADMIN`/`MEMBER`) are ours. Every new
account gets a personal workspace. All IDs are UUIDs.

Agents (`agents`) belong to a workspace and are a name plus a description of
their job; every description change appends an immutable row to
`agent_versions` so runs can reference exactly what the agent was. Archiving is
a soft delete. How agents act (OpenAI + jev, built-in desktop/GitHub/Claude
Code capabilities, approval before outward actions) is ADR 0005.

## Runs (ADR 0006)

```text
POST …/agents/:id/runs ─▶ Run (QUEUED, agent version) + run.created ─▶ BullMQ job {runId}
worker: per-run Redis lock + workspace slot ─▶ RunEngine
  QUEUED → PLANNING: jev routes (choice: capability, noul: multi-step) — OpenAI if jev unavailable
                     multi-step → OpenAI plan (DAG of ≤ 8 steps, validated)
  RUNNING: ready steps in parallel → TaskExecutor (OpenAI tool loop, state saved every step)
           read tool → runs now          outward tool → ApprovalRequest → run parks (WAITING_FOR_APPROVAL)
           DESKTOP / CLAUDE_CODE tools → online runner (RunnerAction) or the worker itself
  approve/reject (API, under the run row lock) → RUNNING + re-queue → executor resumes
  finish: summary (+ jev "objective accomplished?" check) → SUCCEEDED / FAILED
  guards: cancel, active-time limit, token budget, step limit, approval TTL (sweeper)
```

Every change is a `RunEvent` with a per-run sequence. The SSE stream replays
from the database (`afterSequence` / `Last-Event-ID`) and uses Redis pub/sub
only to wake up, sending a heartbeat every 15 seconds.

Local runners (`dostack runner start`) register with their own token and
long-poll `/v1/runner/claim`; claims use `FOR UPDATE SKIP LOCKED`. They never
receive unapproved actions and enforce their own folder allowlist.

Decision log: `specs/adr/`. Security details: `docs/security.md`.
