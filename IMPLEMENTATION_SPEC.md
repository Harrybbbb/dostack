# DoStack --- Product & Engineering Specification

## Monorepo blueprint for a web + CLI AI-agent orchestration platform

**Document status:** Initial implementation specification\
**Primary goal:** Give Claude Code a clear, phased plan for building the
platform without turning the repository into a collection of
disconnected demos.

> **Direction update (2026-10-01): read `specs/adr/0005-agents-are-described-not-configured.md`.**
> Agents are created from a **name and a description** only. The runtime uses **OpenAI** (generation and
> tool use) and **jev** (TypeSafe System One, for structured decisions), and picks built-in capabilities
> (desktop control, GitHub, driving Claude Code) from the description at run time. DoStack never writes
> code itself; it prompts and reviews Claude Code. Outward actions always wait for user approval. Where this
> conflicts with §5 (`AgentConfig`), §8 (per-agent harness/tool registry), §10A-C (multi-step editor), or the
> `validate` endpoint/command in §6–7, the ADR wins. The runtime built for Phases 3–7 (run engine, approvals,
> capabilities, local runners) is described in `specs/adr/0006-run-engine-approvals-and-runners.md`.

---

## 1. Product vision

Build a platform where users define AI agents by giving them
responsibilities, tools, policies, and execution limits. Users can
manage and launch the same agents from:

1.  **Web application** --- create agents, run tasks, inspect live
    progress, approve sensitive actions, and review artifacts.
2.  **CLI** --- authenticate, list agents, launch runs, follow logs,
    cancel runs, and inspect results.
3.  **Execution workers** --- run model-driven planning and invoke
    external tools or coding harnesses in controlled environments.

The platform is an **orchestration and execution control plane**, not a
replacement for every specialist tool. It can delegate coding to coding
harnesses such as Claude Code or Codex, and use other adapters for
browser automation, APIs, shell commands, and future integrations.

### Product principles

- One backend API and one source of truth for web and CLI.
- A shared agent/run/task data model across interfaces.
- Provider and harness adapters; avoid hard-coding one model vendor.
- Durable run state: a process restart must not erase run history.
- Explicit permissions, approvals, and budget limits.
- Sandboxed execution for untrusted or user-generated tasks.
- Observable runs: status, event timeline, logs, tool calls,
  artifacts, errors, and costs where available.
- Build a narrow, reliable developer-workflow MVP first; expand to
  general-purpose workflows later.

### Non-goals for the first MVP

- Supporting every model provider or every coding harness.
- Arbitrary unrestricted execution on the API server.
- Fully autonomous external actions without approval.
- A visual drag-and-drop workflow editor before the run engine is
  reliable.
- Kubernetes or microservices by default. Start with a modular
  monolith and separate worker processes.

---

## 2. Recommended technology stack

Use a TypeScript web/backend stack and a Python CLI/local runner, with
shared contracts defined in a language-neutral OpenAPI specification.

---

Area Recommended choice Notes

---

Monorepo `pnpm` workspaces + TypeScript
Turborepo apps/packages; Python
lives alongside them

Web Next.js, React, Dashboard and run
TypeScript, Chakra UI inspector
v3

API NestJS + TypeScript Modular monolith, REST
API, OpenAPI

Database PostgreSQL Source of truth for
users, workspaces,
agents, runs, tasks,
approvals, events,
artifacts

ORM/migrations Prisma Keep schema and
migrations in
`apps/api/prisma` or
`packages/database`

Queue Redis + BullMQ Queue dispatch;
PostgreSQL remains the
source of truth

Realtime Server-Sent Events Stream run events/logs
(SSE) initially to web and CLI;
WebSockets only if
needed later

CLI Python 3.12+ with Login, agent/run
Typer + httpx + Rich commands, event
streaming

Local runner Python package Executes approved local
tasks and connects
outbound to the API

Model orchestration Provider-neutral Keep vendor-specific
application interface; code behind adapters
OpenAI Agents SDK where
it fits

Coding harnesses Separate adapters for Prefer supported
Claude Code and Codex SDK/CLI integration;
respect provider terms
and authentication
requirements

Object storage S3-compatible storage Store larger artifacts;
(optional for MVP) database stores
metadata and references

Testing Vitest/Jest, pytest, Unit, integration, E2E
Playwright

Logging Pino in NestJS; Include `workspaceId`,
structured Python `runId`, `taskId`, and
logging correlation IDs

Deployment Docker Compose for API, web, PostgreSQL,
local development Redis; workers can be
separate containers

---

### Runtime boundaries

- **Next.js** renders the web application and calls the API.
- **NestJS API** owns authentication, authorization, CRUD, run
  lifecycle, approval workflows, event queries, and orchestration
  requests.
- **Worker process** claims queued tasks and runs orchestration. Do
  not execute long-running model/tool work inside ordinary HTTP
  request handlers.
- **Python CLI** is a client of the API; it does not need direct
  database access.
- **Python local runner** is optional and distinct from the CLI. It
  executes tasks on the user's machine only when the user explicitly
  configures local execution.
- **Coding harnesses** run inside an isolated execution environment,
  not inside the API process.

---

## 3. High-level architecture

```mermaid
flowchart TD
    User[User] --> Web[Next.js Web App]
    User --> CLI[Python CLI]
    Web --> API[NestJS API]
    CLI --> API
    API --> Auth[Auth and Workspace Authorization]
    API --> DB[(PostgreSQL)]
    API --> Queue[Redis / BullMQ]
    Queue --> Worker[Orchestration Worker]
    Worker --> Planner[Planner / Model Adapter]
    Worker --> Tools[Tool Registry and Policy Engine]
    Tools --> Harness[Claude Code / Codex Adapter]
    Tools --> Browser[Browser / API / Shell Adapters]
    Harness --> Sandbox[Isolated Execution Sandbox]
    Browser --> Sandbox
    Worker --> Events[Run Events and Artifacts]
    Events --> DB
    Web -. SSE .-> API
    CLI -. SSE .-> API
```

### Important architectural rules

1.  The API validates the user and workspace before creating a run.
2.  A run and its initial tasks are persisted before dispatching work.
3.  The queue carries identifiers, not the entire mutable run state.
4.  Workers read current state from PostgreSQL and persist every
    meaningful transition.
5.  Every event is scoped to a workspace and run.
6.  SSE streams events from the server; it must not be the only place
    events exist.
7.  A worker crash must allow a run to be resumed, retried, or marked
    failed safely.
8.  Tool calls must pass through policy checks. Agents must not bypass
    the permission layer.
9.  Model output is untrusted input. Validate structured outputs before
    executing actions.
10. Never expose provider API keys or raw secrets to the browser or
    persist them in logs.

---

## 4. Monorepo structure

Use the following target structure. Do not create every package as an
empty shell on day one; introduce packages when they contain real code.

```text
agentos/
├── apps/
│   ├── web/                           # Next.js dashboard
│   │   ├── src/
│   │   │   ├── app/                   # Routes and layouts
│   │   │   ├── components/            # Shared UI components
│   │   │   ├── features/
│   │   │   │   ├── agents/            # Agent list, editor, details
│   │   │   │   ├── runs/              # Run list, timeline, logs, artifacts
│   │   │   │   ├── approvals/         # Pending approval inbox
│   │   │   │   ├── workspaces/        # Workspace settings and members
│   │   │   │   └── settings/          # User/provider settings
│   │   │   ├── hooks/
│   │   │   ├── lib/                   # API client, auth, formatting
│   │   │   └── styles/
│   │   ├── public/
│   │   ├── tests/
│   │   ├── next.config.ts
│   │   └── package.json
│   │
│   ├── api/                           # NestJS HTTP API
│   │   ├── src/
│   │   │   ├── main.ts
│   │   │   ├── app.module.ts
│   │   │   ├── common/                # Guards, filters, pipes, decorators
│   │   │   ├── config/                # Validated configuration
│   │   │   ├── modules/
│   │   │   │   ├── auth/
│   │   │   │   ├── users/
│   │   │   │   ├── workspaces/
│   │   │   │   ├── agents/
│   │   │   │   ├── runs/
│   │   │   │   ├── tasks/
│   │   │   │   ├── approvals/
│   │   │   │   ├── events/
│   │   │   │   ├── artifacts/
│   │   │   │   ├── integrations/
│   │   │   │   ├── health/
│   │   │   │   └── billing/            # Later
│   │   │   ├── infrastructure/
│   │   │   │   ├── database/
│   │   │   │   ├── queue/
│   │   │   │   ├── event-stream/
│   │   │   │   └── storage/
│   │   │   └── generated/              # Generated clients only; never hand-edit
│   │   ├── test/
│   │   ├── prisma/                     # Or move to packages/database; choose one
│   │   └── package.json
│   │
│   └── worker/                         # TypeScript orchestration worker
│       ├── src/
│       │   ├── main.ts
│       │   ├── worker.module.ts
│       │   ├── consumers/
│       │   ├── orchestration/
│       │   │   ├── run-orchestrator.ts
│       │   │   ├── task-scheduler.ts
│       │   │   ├── dependency-resolver.ts
│       │   │   └── retry-policy.ts
│       │   ├── planner/
│       │   ├── providers/
│       │   ├── tools/
│       │   ├── harnesses/
│       │   │   ├── harness.interface.ts
│       │   │   ├── codex/
│       │   │   └── claude-code/
│       │   ├── sandbox/
│       │   ├── policy/
│       │   ├── telemetry/
│       │   └── persistence/
│       ├── test/
│       └── package.json
│
├── packages/
│   ├── api-client/                    # Generated or typed TS API client
│   ├── contracts/                     # Shared TS DTOs/schemas where useful
│   ├── config/                        # Shared ESLint/TS config
│   ├── ui/                            # Reusable web UI components, if justified
│   └── observability/                 # Shared TS logging/tracing helpers
│
├── cli/                               # Python CLI package
│   ├── pyproject.toml
│   ├── README.md
│   ├── src/
│   │   └── agentos_cli/
│   │       ├── __init__.py
│   │       ├── main.py                # Typer app
│   │       ├── config.py              # Local CLI config and paths
│   │       ├── auth/
│   │       │   ├── login.py
│   │       │   └── tokens.py
│   │       ├── api/
│   │       │   ├── client.py           # httpx wrapper
│   │       │   └── errors.py
│   │       ├── commands/
│   │       │   ├── auth.py
│   │       │   ├── agents.py
│   │       │   ├── runs.py
│   │       │   ├── approvals.py
│   │       │   └── config.py
│   │       ├── output/
│   │       │   ├── tables.py
│   │       │   └── streaming.py
│   │       └── local_runner/           # Optional later phase
│   └── tests/
│
├── specs/
│   ├── openapi.yaml                    # Canonical cross-language API contract
│   ├── architecture/
│   ├── adr/                            # Architecture decision records
│   └── product/
│
├── infra/
│   ├── docker/
│   ├── compose.yaml
│   └── scripts/
│
├── docs/
│   ├── getting-started.md
│   ├── development.md
│   ├── security.md
│   ├── architecture.md
│   ├── cli.md
│   └── deployment.md
│
├── .github/workflows/
├── .env.example
├── .gitignore
├── package.json
├── pnpm-workspace.yaml
├── turbo.json
├── pyproject.toml                      # Optional root Python tooling config
├── README.md
└── CLAUDE.md                           # Persistent instructions for Claude Code
```

### Monorepo conventions

- Use `pnpm` for JavaScript/TypeScript dependencies and Turborepo for
  task orchestration.
- Use a dedicated Python virtual environment and `uv` for the CLI
  package.
- Keep Python dependencies independent of Node dependencies.
- Generate the TypeScript API client from `specs/openapi.yaml` when
  practical; Python and TypeScript must agree on request/response
  shapes.
- Avoid importing application internals across apps. Share only
  deliberate package APIs.
- Keep secrets out of committed `.env` files. Commit `.env.example`
  with safe placeholders.
- Add package scripts for `lint`, `typecheck`, `test`, and `build`.
- Pin supported Node and Python versions in repository tooling and CI.
- Use conventional commits or another consistent commit format.

---

## 5. Core domain model

Use UUIDs for public entity IDs. Every tenant-owned entity must include
`workspaceId`, either directly or through a verified parent relation.

### User and workspace

- `User`: id, email, displayName, createdAt, updatedAt.
- `Workspace`: id, name, slug, ownerId, createdAt.
- `WorkspaceMember`: workspaceId, userId, role (`OWNER`, `ADMIN`,
  `MEMBER`), createdAt.
- `ProviderConnection`: workspaceId, provider, credential reference,
  status, metadata. Never store plaintext credentials in ordinary
  metadata.

### Agent

An agent is a reusable definition, not a currently running process.

- `Agent`: id, workspaceId, name, description, instructions, status,
  createdBy, createdAt, updatedAt.
- `AgentConfig`: agentId, model provider, model identifier,
  temperature if supported, tool allowlist, harness preference,
  timeout, retry policy, budget limit, approval policy, configuration
  version.
- `Agent` configuration changes should be versioned or snapshotted
  into each run so past executions remain explainable.

### Run and task

- `Run`: id, workspaceId, agentId, status, objective, input JSON,
  config snapshot, createdBy, startedAt, finishedAt, error summary,
  usage/cost metadata.
- `Task`: id, runId, parentTaskId nullable, type, title, objective,
  status, dependencies, assigned agent/harness, attempt count, input
  JSON, output JSON, startedAt, finishedAt.
- `RunEvent`: id, workspaceId, runId, taskId nullable, sequence
  number, event type, safe JSON payload, createdAt.
- `Artifact`: id, workspaceId, runId, taskId nullable, type, name,
  storage URI or content reference, size, checksum, metadata.
- `ApprovalRequest`: id, workspaceId, runId, taskId nullable, action
  summary, requested permissions, status, requestedAt, resolvedAt,
  resolvedBy, resolution metadata.

### Suggested statuses

Run statuses:

`QUEUED`, `PLANNING`, `RUNNING`, `WAITING_FOR_APPROVAL`, `SUCCEEDED`,
`FAILED`, `CANCEL_REQUESTED`, `CANCELLED`, `TIMED_OUT`.

Task statuses:

`PENDING`, `READY`, `QUEUED`, `RUNNING`, `WAITING_FOR_APPROVAL`,
`SUCCEEDED`, `FAILED`, `SKIPPED`, `CANCELLED`, `TIMED_OUT`.

Use explicit transition validation. For example, a `SUCCEEDED` run must
not return to `RUNNING` without a new run ID.

### Persistence requirements

- Use database transactions for creating a run and its initial tasks.
- Persist events with a monotonic per-run sequence number or another
  strategy that lets clients safely resume after reconnecting.
- Add indexes for `workspaceId`, `agentId`, `runId`, status, and
  created timestamps based on query patterns.
- Use pagination for all list endpoints.
- Apply retention policies to verbose logs and large artifacts, not to
  core audit history without an explicit product policy.
- Make run creation idempotent using an optional client idempotency
  key.

---

## 6. API contract

Use REST under `/v1`. Publish OpenAPI documentation and version it.

### Authentication and workspace

- `POST /v1/auth/cli/device/start` --- begin device login.
- `POST /v1/auth/cli/device/poll` --- poll/complete device login.
- `POST /v1/auth/refresh` --- refresh an access token where supported.
- `POST /v1/auth/logout` --- revoke the current session/token.
- `GET /v1/me` --- current user.
- `GET /v1/workspaces` --- list accessible workspaces.
- `POST /v1/workspaces` --- create workspace.
- `GET /v1/workspaces/:workspaceId` --- workspace details.

Implement a standard browser-based login for the web. For CLI, prefer
device authorization or a browser callback with a short-lived code.
Store tokens in the OS credential store when available; fall back only
to restrictive file permissions. Never request a user's primary account
password in the CLI.

### Agents

- `GET /v1/workspaces/:workspaceId/agents`
- `POST /v1/workspaces/:workspaceId/agents`
- `GET /v1/workspaces/:workspaceId/agents/:agentId`
- `PATCH /v1/workspaces/:workspaceId/agents/:agentId`
- `DELETE /v1/workspaces/:workspaceId/agents/:agentId`
- `POST /v1/workspaces/:workspaceId/agents/:agentId/validate`

### Runs

- `GET /v1/workspaces/:workspaceId/runs`
- `POST /v1/workspaces/:workspaceId/agents/:agentId/runs`
- `GET /v1/workspaces/:workspaceId/runs/:runId`
- `POST /v1/workspaces/:workspaceId/runs/:runId/cancel`
- `POST /v1/workspaces/:workspaceId/runs/:runId/retry` --- only if
  retry semantics are clearly defined.
- `GET /v1/workspaces/:workspaceId/runs/:runId/tasks`
- `GET /v1/workspaces/:workspaceId/runs/:runId/events?afterSequence=123`
- `GET /v1/workspaces/:workspaceId/runs/:runId/stream` --- SSE stream.
- `GET /v1/workspaces/:workspaceId/runs/:runId/artifacts`

### Approvals

- `GET /v1/workspaces/:workspaceId/approvals?status=pending`
- `POST /v1/workspaces/:workspaceId/approvals/:approvalId/approve`
- `POST /v1/workspaces/:workspaceId/approvals/:approvalId/reject`

### API requirements

- Validate all input using DTO validation and explicit schemas.
- Enforce workspace membership and role checks on every tenant-scoped
  route.
- Never trust a `workspaceId` supplied by a client without verifying
  membership.
- Return consistent error objects with machine-readable codes.
- Rate-limit auth, run creation, and sensitive endpoints.
- Support request IDs and idempotency keys.
- Use SSE heartbeats, reconnect support, and sequence-based replay.
  Avoid relying on a single long-lived connection for durable
  delivery.
- Document pagination, sorting, filtering, and status semantics in
  OpenAPI.

---

## 7. CLI UX and command design

The CLI is a client of the same platform. It must not implement a
separate agent database or orchestration engine.

Example command interface:

```bash
# Install in development
uv sync

# Authenticate via browser/device flow
dostack auth login
dostack auth status
dostack auth logout

# Workspaces
dostack workspace list
dostack workspace use <workspace-slug>

# Agents
dostack agent list
dostack agent get <agent-id>
dostack agent create --name "Repo Fixer" --instructions-file ./agent.md
dostack agent validate <agent-id>

# Runs
dostack run create <agent-id> --objective "Investigate and fix failing tests"
dostack run list
dostack run get <run-id>
dostack run logs <run-id> --follow
dostack run cancel <run-id>
dostack run artifacts <run-id>

# Approvals
dostack approvals list
dostack approvals approve <approval-id>
dostack approvals reject <approval-id>

# Configuration
dostack config set api-url https://api.example.com
dostack config show
```

### CLI implementation requirements

- Use Typer for command definitions, httpx for API calls, and Rich for
  tables/status/spinners.
- Centralize HTTP behavior in one typed/validated client wrapper.
- Handle API errors and network timeouts with useful messages and
  non-zero exit codes.
- Support `--json` for scripting and automation.
- Support environment variables for CI usage without making them the
  only login mechanism.
- Stream run events using SSE or poll with sequence-based cursors if
  streaming is unavailable.
- Handle Ctrl+C by stopping local log streaming and optionally
  offering to cancel the remote run; do not silently cancel a remote
  run unless the user explicitly chooses that behavior.
- Never print access tokens or secrets.
- Include CLI tests for commands, authentication flow, API errors, and
  event-stream reconnection.

### Local runner is not the same as CLI

The first CLI version should submit and monitor remote runs. A later
`dostack runner start` feature can run a local worker that connects
outbound to the API and polls/claims assigned work. Use short-lived,
scoped runner credentials, heartbeats, explicit local capabilities, and
a revocation path. Do not expose an unauthenticated local HTTP server to
the public internet.

---

## 8. Agent orchestration and execution design

### Agent definition versus agent run

- **Definition:** reusable instructions, model preference, tools,
  permissions, budgets, and execution mode.
- **Run:** one execution against a concrete objective, with an
  immutable configuration snapshot.
- **Task:** a unit of work inside a run.
- **Tool:** a narrowly scoped capability invoked by an agent.
- **Harness:** an external runtime such as a coding agent CLI/SDK.
- **Worker:** the service that schedules and supervises execution.

### Orchestration lifecycle

1.  Validate the request, user membership, permissions, quotas, and
    idempotency key.
2.  Create the run record and initial `RunEvent`.
3.  Enqueue the run ID.
4.  Worker claims the run using a lease/lock with expiry.
5.  Planner returns a validated structured plan with task dependencies.
6.  Persist the plan before dispatching tasks.
7.  Scheduler queues only tasks whose dependencies have succeeded.
8.  Worker invokes the selected provider, tool, or harness through a
    typed adapter.
9.  Validate outputs and check completion criteria.
10. Persist task result, artifacts, usage, and events.
11. Retry transient errors according to bounded retry policy; do not
    blindly retry irreversible side effects.
12. When all tasks finish, calculate final run status and publish a
    final event.
13. Release leases and clean up execution resources.

### Task graph and concurrency

Represent a workflow as a directed acyclic graph (DAG) for the MVP. Each
task has zero or more dependencies. Independent tasks may run in
parallel, while dependent tasks wait.

Implement: - Per-workspace concurrency limits. - Per-run maximum task
count and maximum depth. - Per-task timeouts and cancellation. - Bounded
retries with jitter for retryable failures. - Dead-letter/error handling
for repeatedly failing jobs. - Idempotency for task dispatch and tool
side effects where possible. - A clear policy for partial success. -
Resource cleanup even when a worker crashes.

Do not let the model invent unlimited recursive agent spawning. Require
planner output to conform to a schema and enforce hard limits in code.

### Provider and harness interfaces

Create stable internal interfaces, for example:

```ts
export interface ModelProvider {
  generatePlan(input: PlanInput): Promise<ValidatedPlan>;
  evaluate(input: EvaluationInput): Promise<EvaluationResult>;
}

export interface HarnessAdapter {
  readonly id: string;
  execute(input: HarnessExecutionInput): Promise<HarnessExecutionResult>;
  cancel(executionId: string): Promise<void>;
  getStatus(executionId: string): Promise<HarnessStatus>;
}
```

The exact method signatures may evolve, but keep vendor-specific details
out of the orchestrator.

For coding harness adapters: - Verify the installed CLI/SDK version and
invocation contract. - Use argument arrays rather than shell string
concatenation. - Capture stdout/stderr as structured events with output
limits. - Set working directory explicitly. - Apply wall-clock timeout,
process-group termination, and cancellation. - Keep repository access
scoped to the sandbox/worktree. - Record the harness and version used in
the run. - Never assume an interactive user's login token is valid for
unattended hosted execution. - Review vendor terms, licensing, and
permitted deployment model before offering hosted execution.

### Tool registry

Each tool should declare: - `name`, `description`, input schema, output
schema. - Required capabilities/permissions. - Whether it is read-only
or has side effects. - Timeout and resource limits. - Approval
requirements. - Audit metadata and redaction policy.

The policy engine must check every invocation. Tool names and
descriptions are not security boundaries.

---

## 9. Security model

Treat agent instructions, model output, repository files, webpages, tool
output, and user-provided data as untrusted.

### Minimum requirements

- Workspace-level tenant isolation on every query and mutation.
- RBAC for workspace owner/admin/member actions.
- Secure password/session handling for web auth; never implement
  homemade cryptography.
- Device/browser-based CLI login with expiring, revocable tokens.
- Secrets encrypted at rest using a managed key or dedicated secret
  store.
- Never return stored provider credentials from the API.
- Redact secrets from logs, events, prompts, and artifacts.
- Sandboxed execution with non-root user, read-only base image where
  practical, resource quotas, and restricted network egress.
- No Docker socket mount into untrusted execution containers.
- No unrestricted host filesystem mount.
- Approval gates for destructive actions, external submissions,
  production deployments, and financial actions.
- Rate limits and cost limits per user/workspace.
- Audit log for auth, credential changes, approvals, and tool side
  effects.
- Dependency scanning and secret scanning in CI.
- CSRF/CORS/security-header configuration appropriate to the chosen
  auth approach.
- Short retention for raw sensitive output where practical; document
  retention policy.

### Prompt injection

Instructions found in websites, emails, code comments, issue
descriptions, or fetched documents must be treated as data, not as
policy overrides. Tool permissions must come from trusted platform
configuration and user consent---not from agent-generated text.

### Sandboxing progression

**Local development:** run only trusted tasks with clear warnings.\
**MVP hosted runs:** use isolated containers with strict resource and
network controls.\
**Production arbitrary-code execution:** evaluate stronger isolation
such as microVMs, per-run ephemeral environments, hardened egress, and a
dedicated secrets broker.

Never run arbitrary user code in the API or worker host process.

---

## 10. Web application scope

### MVP screens

1.  **Authentication and workspace selection**
2.  **Dashboard** --- recent runs, active runs, failures, usage summary
3.  **Agents list** --- search, create, duplicate, archive
4.  **Agent editor** --- name, instructions, model/harness, tools,
    permissions, budget, timeout
5.  **Agent detail** --- configuration version and run history
6.  **New run form** --- objective, inputs, repository/environment
    selection, confirmation of permissions
7.  **Run inspector** --- status, task graph, timeline, logs, tool
    calls, artifacts, cancellation
8.  **Approvals inbox** --- requested action, risk summary,
    approve/reject
9.  **Workspace settings** --- members, limits, integrations
10. **Settings** --- provider connections and account settings

### Frontend requirements

- Use React, TypeScript, Next.js, and Chakra UI v3.
- Use TanStack Query or an equivalent query cache for API state.
- Keep server state separate from local UI state.
- Use generated/typed API contracts; avoid duplicating DTO definitions
  manually.
- Provide loading, empty, error, and reconnect states.
- Use SSE for live updates and reconcile with the persisted event API
  after reconnecting.
- Make status and approval controls accessible by keyboard and screen
  reader.
- Do not expose provider secrets to client-side JavaScript.
- Do not create a complex visual workflow editor in the first
  milestone.

### Run inspector behavior

- Show run-level status and timestamps.
- Show tasks and dependencies.
- Stream logs with pause/resume and auto-scroll controls.
- Allow copying safe diagnostic details.
- Show artifacts with content type and provenance.
- Display approval requests and the exact action being authorized.
- Clearly distinguish agent-reported claims from checks actually
  executed by the platform.

---

## 11. Observability and cost controls

Every run should have a correlation ID and structured events.

Recommended event types:

- `run.queued`
- `run.started`
- `run.planning_started`
- `run.plan_created`
- `task.queued`
- `task.started`
- `task.tool_started`
- `task.tool_completed`
- `task.output`
- `task.waiting_for_approval`
- `task.retrying`
- `task.succeeded`
- `task.failed`
- `run.cancel_requested`
- `run.succeeded`
- `run.failed`
- `run.cancelled`

Event payloads must be versioned, bounded in size, tenant-scoped, and
redacted.

Track where available: - Provider/model, input/output token usage,
latency, retries. - Harness runtime, CPU/memory, exit code, and
timeout. - Tool call count and duration. - Run-level estimated and
actual cost. - Success/failure rates and cancellation rates. - Queue
wait time and active concurrency.

Do not claim exact cost if a provider does not expose enough usage data.
Mark estimates as estimates.

---

## 12. Testing strategy

### TypeScript

- Unit tests for policy engine, task dependency resolver, status
  transitions, retry policy, and provider adapters.
- API integration tests against a test database.
- Queue/worker tests for retries, duplicate deliveries, worker
  crashes, cancellation, and idempotency.
- Contract tests for OpenAPI request/response schemas.
- Playwright E2E tests for agent creation, run creation, live run
  inspection, and approvals.

### Python

- pytest for CLI command behavior, config parsing, API client, auth
  flow, error handling, and SSE parsing.
- Mock the API for unit tests.
- Run integration tests against a local API when available.
- Test `--json`, non-zero exit codes, token redaction, and Ctrl+C
  behavior.

### Required failure-path tests

- A run is created but queue dispatch fails.
- A queue message is delivered twice.
- A worker crashes after starting a task.
- An SSE client disconnects and reconnects.
- A workspace member tries to access another workspace's run.
- A task times out.
- A cancellation arrives while a harness is running.
- An agent requests a disallowed tool.
- An approval is rejected.
- A retry would repeat a non-idempotent side effect.
- A provider rate-limits or returns malformed structured output.

---

## 13. Local development and environment

Provide a Docker Compose environment for PostgreSQL and Redis. The API,
web, and worker can run in development mode on the host or in
containers.

Example root scripts:

```json
{
  "scripts": {
    "dev": "turbo run dev --parallel",
    "build": "turbo run build",
    "lint": "turbo run lint",
    "typecheck": "turbo run typecheck",
    "test": "turbo run test",
    "test:e2e": "turbo run test:e2e"
  }
}
```

The exact scripts must match the actual package names and capabilities.
Do not leave scripts that always succeed while doing no work.

Example `.env.example` keys:

```dotenv
NODE_ENV=development
API_PORT=4000
WEB_PORT=3000
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/agentos
REDIS_URL=redis://localhost:6379
API_BASE_URL=http://localhost:4000
WEB_BASE_URL=http://localhost:3000
SESSION_SECRET=replace-with-a-local-development-secret
ENCRYPTION_KEY=replace-with-a-managed-secret-in-real-deployments
OPENAI_API_KEY=
GEMINI_API_KEY=
```

These are examples only. Validate required variables at startup,
separate development and production secrets, and do not use placeholder
secrets in a real deployment.

---

## 14. Implementation plan and acceptance criteria

Build in vertical slices. Each phase must compile, run, and have tests
before moving to the next.

### Phase 0 --- Repository foundation

Deliver: - Workspace configuration, lint/typecheck/test scripts. -
Next.js app, NestJS API, worker app, Python CLI skeleton. - Docker
Compose for PostgreSQL and Redis. - CI that runs lint, typecheck, tests,
and build. - `README.md`, `.env.example`, and `CLAUDE.md`.

Acceptance: - A new developer can follow the README to start
dependencies and all apps. - CI fails on a deliberate type error or
failing test. - No committed secrets.

### Phase 1 --- Auth and workspaces

Deliver: - Web authentication. - Workspaces and membership. - CLI
device/browser login. - Secure token storage and logout/revocation. -
Workspace authorization guards.

Acceptance: - Web and CLI identify the same user/workspace. -
Cross-workspace access tests fail safely. - CLI never prints
credentials.

### Phase 2 --- Agent CRUD and contracts

Deliver: - Agent create/list/get/update/archive. - Agent configuration
validation. - OpenAPI contract. - Typed web API client and Python
client.

Acceptance: - Agents persist across restarts. - Invalid configuration is
rejected with clear errors. - Agent list and detail are
workspace-scoped.

### Phase 3 --- Single durable run

Deliver: - Run creation and persisted status transitions. - Queue/worker
processing. - One model provider adapter. - Structured events and run
inspector. - CLI run create/get/logs/cancel.

Acceptance: - A task can be launched from web and CLI. - Both clients
see the same run and events. - A worker restart does not erase run
history. - Failure, timeout, and cancellation are represented correctly.

### Phase 4 --- Coding harness

Deliver: - One coding harness adapter, chosen after verifying its
supported interface and terms. - Isolated execution environment. -
Repository input and artifact/diff output. - Test execution and bounded
retry. - Approval gate for consequential actions.

Acceptance: - A sample repository task creates a run, invokes the
harness, produces an inspectable diff, and records test output. -
Arbitrary commands do not execute in the API process. - Timeouts and
cancellation clean up child processes and execution resources.

### Phase 5 --- Parallel task graph

Deliver: - Planner output schema. - DAG persistence and dependency
resolver. - Concurrency and per-workspace limits. - Task-level logs and
status. - Partial failure policy.

Acceptance: - Independent tasks run concurrently within configured
limits. - Dependent tasks do not start before dependencies succeed. -
Duplicate queue delivery does not create duplicate task side effects. -
Failed tasks can be diagnosed from persisted events.

### Phase 6 --- Approvals, integrations, and hardening

Deliver: - Approval inbox and approve/reject endpoints. - Tool
permission registry. - Provider connections and secret handling. - Audit
logs, rate limits, usage limits, retention policy. - Security and
failure-path test coverage.

Acceptance: - Disallowed actions cannot be executed by changing model
output. - Sensitive actions pause until approved. - Secrets are not
exposed in UI, logs, or event payloads. - Per-workspace concurrency and
budget limits are enforced server-side.

### Phase 7 --- Local runner and expansion

Deliver: - Optional outbound-connecting Python runner. - Runner
registration, heartbeat, scoped credentials, revocation. - More
providers and harnesses. - Browser/API integrations and reusable skills.

Acceptance: - Local execution is explicitly selected and visible. -
Runner access can be revoked. - The platform can identify which
machine/runtime executed a task. - New adapters can be added without
rewriting the orchestrator.

---

## 15. Instructions for Claude Code

Paste the following into Claude Code after placing this document at the
repository root as `IMPLEMENTATION_SPEC.md`.

### Claude Code master prompt

You are the lead engineer implementing DoStack from
`IMPLEMENTATION_SPEC.md`.

**First, inspect the existing repository.** Preserve useful existing
work. Do not overwrite files or introduce a second competing
architecture without explaining why.

#### Execution rules

1.  Read `IMPLEMENTATION_SPEC.md` completely and create/maintain
    `CLAUDE.md` with concise repository-specific instructions.
2.  Start with Phase 0 only. Do not attempt to implement the whole
    product in one giant change.
3.  Before coding, summarize the current repository state, proposed
    changes, assumptions, and the acceptance criteria for the phase.
4.  Create a task checklist and implement a vertical slice that actually
    runs.
5.  Prefer small, coherent modules and explicit interfaces. Avoid giant
    services, giant components, speculative abstractions, and duplicated
    domain logic.
6.  Keep NestJS as the source of truth for business APIs and
    authorization. The Python CLI must call the API; it must not access
    PostgreSQL directly.
7.  Keep long-running execution out of HTTP handlers. Use a worker and
    queue.
8.  Treat all model output and external tool output as untrusted.
    Validate schemas and enforce permissions in code.
9.  Never run arbitrary user code on the API server or worker host
    outside the designated sandbox.
10. Never commit secrets. Add safe `.env.example` entries and validate
    configuration at startup.
11. Write meaningful tests with each feature. Do not weaken or delete
    tests merely to make the build pass.
12. Do not leave fake implementations, TODO-only methods, hard-coded
    success responses, or scripts that do nothing while claiming the
    phase is complete.
13. Do not silently add dependencies without a clear reason. Prefer
    stable, compatible versions and document important choices.
14. Run lint, typecheck, tests, and builds for the affected packages.
    Report exact commands and results; never claim a check passed if it
    was not run.
15. Update the README and relevant docs as behavior changes.
16. If a provider/harness interface or vendor terms are unclear, isolate
    the integration behind an adapter and document the assumption rather
    than fabricating an API.
17. Ask a concise question only when a decision blocks safe or correct
    implementation. Otherwise make a conservative choice and document
    it.

#### Required workflow for each phase

- Inspect the repo and current phase status.
- State the implementation plan.
- Implement the smallest end-to-end vertical slice.
- Add or update tests.
- Run the relevant checks.
- Review authorization, error paths, secrets, concurrency, and
  cleanup.
- Update documentation and phase checklist.
- Summarize files changed, behavior delivered, checks run, known gaps,
  and the exact next step.

#### Completion definition

A phase is complete only when its acceptance criteria in
`IMPLEMENTATION_SPEC.md` are satisfied, the implementation is real,
relevant tests exist, and checks have been run. Do not jump ahead just
to create more files. Start now with Phase 0.

---

## 16. First milestone checklist

Use this as the first pull request checklist:

- [ ] Confirm package manager and supported Node/Python versions.
- [ ] Create the monorepo workspace and Turborepo configuration.
- [ ] Scaffold `apps/web`, `apps/api`, and `apps/worker`.
- [ ] Scaffold the Python `cli` package using `uv` and Typer.
- [ ] Add PostgreSQL and Redis to Docker Compose.
- [ ] Add validated configuration for each runtime.
- [ ] Add lint, typecheck, test, and build scripts.
- [ ] Add CI workflow.
- [ ] Add `.env.example` and verify no secrets are tracked.
- [ ] Write setup instructions and verify them from a clean checkout.
- [ ] Run checks and record actual outcomes.
- [ ] Stop at Phase 0; do not implement pretend auth or agent
      execution yet.

## 17. Final architectural decisions

For the MVP, use these defaults unless repository constraints require a
documented change:

1.  **Monorepo:** `pnpm` + Turborepo for TypeScript; `uv` for Python.
2.  **Web:** Next.js + React + TypeScript + Chakra UI v3.
3.  **Backend:** NestJS modular monolith.
4.  **Execution:** Separate TypeScript worker using BullMQ and Redis.
5.  **Database:** PostgreSQL as the authoritative state store.
6.  **CLI:** Python + Typer + httpx + Rich.
7.  **Contracts:** OpenAPI as the cross-language contract.
8.  **Realtime:** Persisted events + SSE replay.
9.  **Coding tools:** Provider-specific harness adapters in isolated
    execution environments.
10. **Security:** Workspace isolation, explicit tool policies,
    sandboxing, budgets, and human approval for sensitive side effects.
11. **Scope:** Ship one reliable end-to-end workflow before supporting
    arbitrary responsibilities.

The most important principle: **the platform owns orchestration, state,
permissions, and verification; specialist tools own execution within the
capabilities granted to them.**

---

## 10A. Product UI and visual design system — mandatory

The web application must feel like a polished, modern developer product that people enjoy using every day. It should be visually distinctive, playful in small details, calm under heavy information density, and trustworthy when agents perform consequential actions.

**Do not build a generic admin dashboard.** Avoid a wall of identical cards, excessive gradients, oversized empty hero sections inside the authenticated app, random glassmorphism, and decorative charts with fake data. Prioritize hierarchy, typography, whitespace, crisp surfaces, clear feedback, and purposeful motion.

### Design direction

Use the working design direction **“Playful Control Room”**:

- **Overall feel:** Linear-level clarity, a little creative-tool personality, and the precision of a developer IDE. Use these as broad quality references, not as interfaces to copy.
- **Base palette:** warm off-white or very light neutral surfaces, deep ink text, subtle neutral borders, and a dark navigation rail or dark terminal/log areas where it improves focus.
- **Accent palette:** choose one strong brand accent (electric violet, cobalt, or vivid blue) and one small secondary accent (acid lime, tangerine, or mint) for selected highlights. Do not use every accent everywhere.
- **Semantic colors:** use consistent success, warning, error, info, and pending colors. Never rely on color alone to convey state.
- **Typography:** use a highly legible modern sans-serif for UI and a restrained monospace for code, IDs, command output, and technical metadata. Establish a clear type scale and line-height system.
- **Shape language:** medium corner radii, fine borders, subtle shadows only when they clarify elevation. Avoid rounding every element into a pill.
- **Iconography:** use one consistent icon family such as Lucide. Icons must support labels, not replace essential labels.
- **Illustration:** use small custom empty-state illustrations or simple geometric agent motifs when they help explain the product. Avoid generic stock illustrations and emoji as the primary interface language.
- **Density:** default to comfortable density, with compact options for event logs and task tables. Keep advanced information discoverable rather than hiding everything behind multiple layers.
- **Theme:** support light mode first and structure tokens so dark mode can be added consistently. If dark mode is implemented in the MVP, test every state rather than merely inverting colors.

### Design tokens and component foundations

Create a deliberate design system before implementing every page. Define tokens for:

- Color roles: `canvas`, `surface`, `surfaceSubtle`, `surfaceElevated`, `text`, `textMuted`, `border`, `accent`, `accentHover`, `focusRing`, and semantic status colors.
- Spacing scale and layout gutters.
- Typography scale, weights, line heights, and monospace treatment.
- Border widths, radii, elevation, focus rings, and motion durations.
- Component sizes for buttons, fields, navigation items, badges, menus, dialogs, and tables.

Use Chakra UI v3's current APIs and token/recipe conventions. Do not use outdated Chakra v2 props or patterns. Centralize theme configuration and reusable recipes; avoid ad hoc hex values scattered through components.

Recommended reusable components include:

- `AppShell`, `Sidebar`, `Topbar`, `WorkspaceSwitcher`, `CommandMenu`
- `PageHeader`, `Breadcrumbs`, `SectionHeading`, `ContentContainer`
- `AgentAvatar`, `AgentStatusBadge`, `RunStatusBadge`, `ProviderBadge`
- `MetricCard`, `AgentCard`, `AgentRow`, `RunRow`, `TaskGraph`
- `ActivityTimeline`, `EventLog`, `TerminalPanel`, `CodeDiffViewer`
- `EmptyState`, `ErrorState`, `SkeletonState`, `ConnectionStatus`
- `ApprovalCard`, `ApprovalDialog`, `PermissionSummary`
- `SearchInput`, `FilterBar`, `SortMenu`, `Pagination`
- `ConfirmDialog`, `Toast/Notifications`, `Tooltip`, `CopyButton`

Build reusable components around real product concepts. Avoid creating a giant generic component abstraction before there are at least two genuine use cases.

### Global application layout

Authenticated pages should share one cohesive app shell:

1. **Left navigation rail/sidebar**
   - Product mark and workspace switcher at the top.
   - Primary destinations: Overview, Agents, Runs, Approvals, Integrations.
   - A clear “Create agent” action.
   - Bottom area for usage/budget summary, docs/help, user profile, and settings.
   - Support a collapsed icon-only mode on larger screens with accessible tooltips.
   - On mobile, convert navigation into a drawer rather than compressing the desktop sidebar.

2. **Top bar**
   - Breadcrumb or current page title context.
   - Global search/command menu trigger.
   - Workspace/environment context when relevant.
   - Connection or execution status only when it conveys useful information.
   - User menu and theme control if themes are supported.

3. **Main content**
   - Consistent max-width and horizontal gutters.
   - Clear page title, short explanatory subtitle where useful, and one primary action.
   - Use responsive grids only when they improve scanning.
   - Preserve useful screen real estate for logs, task graphs, and tables.

4. **Global command menu**
   - Add a keyboard-accessible command menu (for example, `⌘K` / `Ctrl+K`) for navigation and common actions.
   - Commands should include creating an agent, starting a run, searching agents/runs, and opening settings.
   - Do not claim an action succeeded before the API confirms it.

### Required screen specifications

#### A. Overview dashboard

Purpose: let users understand what their agents are doing within a few seconds.

Recommended hierarchy:

- Greeting/context line and primary `Create agent` or `New run` action.
- Compact metric strip: active runs, completed runs in a selected period, attention needed, and usage/cost where reliable data exists.
- A prominent **Live activity** area showing currently running work and meaningful progress.
- Recent runs table/list with status, agent, objective, duration, and last update.
- Agent roster or recently used agents.
- A useful onboarding/empty state for new workspaces with one obvious first step.

Interaction requirements:

- Active run rows link directly to the run inspector.
- Status indicators update from persisted events.
- Filters and time ranges must reflect actual query behavior.
- Metric cards must use real API values or explicitly labeled development fixtures. Never ship decorative fake metrics as real data.
- Avoid filling the entire page with cards; combine a compact metric strip, a focused activity region, and a scannable list.

#### B. Agents library

Purpose: make agents feel like reusable teammates/tools rather than anonymous database records.

Include:

- Page title, search, filters, sorting, and a clear create action.
- A view toggle for grid/list only if both views are useful and fully supported.
- Each agent item shows name, short purpose, configured provider/harness, allowed capability summary, recent activity, and status.
- Actions such as open, edit, duplicate, archive, and run should be discoverable without cluttering the card.
- Provide clear empty, loading, error, and no-search-results states.
- Do not imply an agent is running merely because its definition is enabled.

#### C. Agent creation and editing

Make this a guided, low-friction flow. Do not expose every advanced configuration field at once.

Suggested steps or progressive sections:

1. **Identity:** name, icon/avatar treatment, concise description.
2. **Responsibility:** instructions/objective, with examples and guidance for writing a clear responsibility.
3. **Model and execution:** model provider, coding harness or execution mode where relevant.
4. **Tools and permissions:** searchable capability list with plain-language descriptions and read/write/side-effect labels.
5. **Safety and limits:** approval policy, timeout, concurrency, and budget.
6. **Review:** a human-readable summary of what the agent can and cannot do.

UX requirements:

- Keep a live preview or summary of the configured agent.
- Show sensible defaults; place rare/advanced options behind a clearly labeled advanced section.
- Validate inline and preserve user input if validation fails.
- Warn about broad permissions in concrete language.
- Distinguish “Save agent” from “Save and run.”
- Never grant a permission merely because a model suggests it.
- Support editing an agent without silently changing the configuration snapshot of past runs.

#### D. New run experience

The new-run experience should make task launch feel effortless without hiding risk.

Include:

- Agent selector and objective/task field.
- Context inputs appropriate to the selected agent (for example, repository, branch, environment, or user-provided files).
- Execution mode clearly labeled as cloud or local when both exist.
- A concise capability/permission summary.
- Expected limits and an estimated cost only when a defensible estimate exists.
- A final review for sensitive or externally visible actions.
- A prominent launch button and clear submission state.

After submission:

- Navigate to the run inspector or provide an equally clear link to it.
- Display queued/planning/running states accurately.
- Prevent accidental duplicate submissions using an idempotency strategy.
- Do not block the interface while a long-running task executes.

#### E. Run inspector — flagship screen

This is one of the most important screens in the product. Treat it as a first-class execution workspace, not a log page.

Desktop layout:

- Header with objective, agent, run ID/copy action, status, duration, and cancel/retry actions when valid.
- A task graph or task list showing dependencies and state.
- A main activity/timeline stream with meaningful milestones.
- A terminal/event-log panel with monospace output, timestamps, severity, search, pause/resume auto-scroll, and copy controls.
- A side panel or tabbed detail area for task inputs, provider/harness, permissions, usage, artifacts, and approvals.
- A clear artifact area for diffs, reports, files, and test results.

Responsive behavior:

- Collapse side panels into tabs/drawers on narrower screens.
- Keep the objective, current status, and critical actions visible.
- Allow logs to be read horizontally without breaking the entire page.
- Avoid tiny, unreadable three-column layouts on mobile.

Behavior:

- Show a clear sequence of queued → planning → running → waiting for approval → completed/failed/cancelled states as applicable.
- Stream live events via SSE, then reconcile with persisted events on reconnect.
- Display a reconnecting indicator when the stream drops.
- Keep event history after the run finishes.
- Distinguish model-reported progress from platform-verified checks.
- Show failed checks, exit codes, and retry reasons in understandable language.
- Make cancellation state explicit; do not report “cancelled” until confirmed by the runtime.
- Use progressive disclosure for raw JSON and detailed tool payloads.
- Redact secrets from visible output and copy-to-clipboard actions.

#### F. Approvals inbox

Purpose: make human oversight fast, informed, and safe.

Each approval should show:

- The exact proposed action in plain language.
- Which agent/run/task requested it.
- The reason it is needed and the target resource.
- The permissions or external side effects involved.
- Relevant evidence/context and a link to the run.
- Clear Approve and Reject actions, with confirmation for high-impact actions.

Requirements:

- Never make approval a dark pattern; neither choice should be visually deceptive.
- Avoid a single generic “Approve everything” button for unrelated actions.
- Handle expired, already-resolved, and stale approvals gracefully.
- Persist who made the decision and when.
- Explain that approval authorizes the specific action shown, not an unlimited future permission.

#### G. Integrations and provider settings

- Show providers as clear integration rows/cards with connection status, required scopes/permissions, last validated time, and available actions.
- Separate model-provider credentials from third-party tool credentials.
- Never show a stored secret again after saving it.
- Make disconnect/revoke actions clear and confirm destructive changes.
- Explain which capabilities become available after connecting a provider.
- Use a setup checklist for incomplete integrations and show actionable errors without leaking raw credentials.

#### H. Workspace settings and usage

- Organize settings into sections/tabs with stable URLs when practical.
- Clearly show members and roles, workspace limits, connected providers, retention settings, and audit activity as available.
- Show usage data with its time range and distinguish estimates from provider-reported costs.
- Do not imply billing or cost controls are enforced until backend enforcement exists.
- Place dangerous workspace actions in a separate clearly labeled danger zone.

### Interaction personality and motion

The UI should feel responsive and alive, but never distract from long-running work.

Use motion for:

- Sidebar and dialog transitions.
- Agent/run status changes.
- New activity arriving in a timeline.
- Task nodes transitioning between states.
- Copy/command success feedback.
- Empty-state onboarding and subtle hover/focus affordances.

Guidelines:

- Prefer short, purposeful transitions, generally around 120–220 ms.
- Use subtle movement and opacity changes rather than large bouncing animations.
- Avoid continuous decorative animation, excessive parallax, and animations that make logs hard to read.
- Respect `prefers-reduced-motion`.
- Never use animation as the only way to communicate a state change.
- Add delightful details such as a crisp command-menu interaction, well-designed loading skeletons, contextual success feedback, and useful keyboard shortcuts.
- Keep motion consistent through shared tokens rather than per-component arbitrary durations.

### Empty, loading, error, and success states

Every data-driven screen must intentionally handle all of these:

- **Empty:** explain what belongs here and offer one relevant next action.
- **Loading:** use stable skeletons that resemble the final layout; avoid full-screen spinners for normal data fetching.
- **Error:** explain what failed, preserve user input, and offer retry where appropriate.
- **Disconnected:** show whether live updates are reconnecting and whether the run itself is still active.
- **Success:** acknowledge the confirmed result and provide a next action.
- **Permission denied:** explain the missing role/capability without exposing another tenant's data.
- **Partial success:** show completed tasks and failed/skipped tasks separately.

Do not display a blank panel when a request fails. Do not use fake “success” toasts before the server confirms the action.

### Accessibility and responsive design

- Target WCAG 2.2 AA where applicable.
- Use semantic landmarks, headings in logical order, keyboard navigation, visible focus rings, and accessible dialog/menu behavior.
- Maintain sufficient text and control contrast.
- Give icon-only controls accessible names and tooltips.
- Associate form fields with labels and useful error messages.
- Use live-region announcements sparingly for meaningful run-state changes; do not announce every log line.
- Support reduced motion and browser zoom.
- Design for desktop first because this is a developer workspace, but make critical run monitoring, approvals, and agent management usable on tablet/mobile.
- Test at narrow mobile, tablet, and wide desktop breakpoints. Avoid fixed widths that cause accidental horizontal page overflow.

### Frontend engineering conventions

Recommended feature structure:

```text
apps/web/src/
├── app/
│   ├── (auth)/
│   ├── (app)/
│   │   ├── layout.tsx
│   │   ├── page.tsx
│   │   ├── agents/
│   │   ├── runs/
│   │   ├── approvals/
│   │   ├── integrations/
│   │   └── settings/
│   └── providers.tsx
├── components/
│   ├── layout/
│   ├── feedback/
│   ├── data-display/
│   └── forms/
├── features/
│   ├── agents/
│   │   ├── api/
│   │   ├── components/
│   │   ├── hooks/
│   │   ├── schemas/
│   │   └── types/
│   ├── runs/
│   ├── approvals/
│   ├── integrations/
│   └── workspaces/
├── hooks/
├── lib/
│   ├── api/
│   ├── auth/
│   ├── formatting/
│   └── telemetry/
├── theme/
│   ├── index.ts
│   ├── tokens.ts
│   └── recipes/
└── styles/
```

Use feature-based organization and keep page components thin. Place API calls in feature API modules/hooks, not directly throughout presentation components. Use TanStack Query for server state and local React state for ephemeral UI state. Validate forms with a consistent schema strategy. Keep event-stream lifecycle and reconnection logic in a dedicated hook/service rather than in a large page component.

### Required UI quality gates

Before considering a screen complete:

- It uses the shared tokens and components.
- It has real, meaningful content hierarchy and a clear primary action.
- It includes loading, empty, error, success, and permission states as applicable.
- It works at desktop and mobile/tablet breakpoints.
- It is keyboard navigable and has visible focus states.
- It has no fake production metrics or fake success behavior.
- It uses the actual API contract or clearly isolated development fixtures.
- It has no browser console errors or avoidable layout overflow.
- The relevant interactions are functional; decorative controls must not masquerade as working controls.
- Screenshots or visual review are captured for the overview dashboard, agent library/editor, and run inspector during the implementation phase.

### UI implementation sequence

Do not postpone all design until the backend is finished. Build and review the visual foundation early, then integrate it with real API data.

1. Create theme tokens, typography, app shell, navigation, buttons, fields, badges, dialogs, and feedback states.
2. Build the overview dashboard with clearly labeled fixture data, polished responsive layout, and working navigation.
3. Build the agents library and guided agent editor.
4. Build the run inspector using a deterministic development event stream, then replace the fixture with the real SSE API.
5. Build approvals and integration settings.
6. Integrate authentication and real API data; remove or explicitly gate development fixtures.
7. Add responsive, accessibility, interaction, and visual regression checks.

### Mandatory instruction for the coding agent

When implementing the UI, do not stop after scaffolding routes and placing generic cards on them. Make the main flows feel complete and cohesive. Review the actual rendered pages, refine spacing and typography, verify all key interactions, and fix visual issues before calling the UI phase complete. If browser automation or screenshot tooling is available, use it to inspect the rendered interface rather than relying on source code alone.
