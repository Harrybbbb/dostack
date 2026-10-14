# DoStack

A platform for defining AI agents (responsibilities, tools, policies, and
limits) and launching them from a web app or a CLI. Agents are run and
supervised by separate worker processes. The full product and engineering plan
is in [`IMPLEMENTATION_SPEC.md`](IMPLEMENTATION_SPEC.md).

**Status: all phases (0–7) are complete.** Define an agent with a name and a
description, give it something to do, and follow the run live in the web app
or the CLI. DoStack routes the work (jev), plans multi-step jobs (OpenAI),
and acts through built-in capabilities: your Mac's or Windows PC's apps, GitHub pull requests,
or Claude Code for coding (DoStack supervises; it never writes code itself).
Anything that changes something waits for your approval. Local runners let a
machine do desktop and coding work for a hosted DoStack.

## What's here

| Path                 | What it is                                                                         |
| -------------------- | ---------------------------------------------------------------------------------- |
| `apps/api`           | NestJS API (`/v1`). Owns business logic, auth (Phase 1+), and the database.        |
| `apps/worker`        | Run engine (Nest standalone context): queue consumer, OpenAI + jev, capabilities.  |
| `packages/db`        | Prisma schema, migrations, generated client, and helpers shared by API and worker. |
| `apps/web`           | Next.js + Chakra UI v3 dashboard.                                                  |
| `apps/desktop`       | DoStack for Mac (Electron): the web app in a Mac window, plus the voice notch.     |
| `cli`                | Python CLI (`dostack`), a pure API client managed with uv.                         |
| `packages/contracts` | Shared zod schemas for cross-app contracts.                                        |
| `packages/config`    | Shared TypeScript and ESLint configuration.                                        |
| `specs/`             | OpenAPI contract and architecture decision records.                                |
| `infra/compose.yaml` | PostgreSQL 17 and Redis 7 for local development.                                   |

## Prerequisites

- Node.js 22.12 or newer (see `.node-version`)
- pnpm 10 (`npm install -g pnpm@10`)
- Docker (for PostgreSQL and Redis)
- [uv](https://docs.astral.sh/uv/) (for the Python CLI; it installs Python 3.12 itself)

## Getting started

```bash
cp .env.example .env     # then set BETTER_AUTH_SECRET: openssl rand -base64 48
pnpm install
pnpm infra:up            # starts PostgreSQL + Redis and waits until healthy
pnpm db:migrate          # applies database migrations
pnpm dev                 # api :4000, web :3000, worker, and contracts in watch mode
```

Open http://localhost:3000 and create an account. You'll land on the overview
with your personal workspace. To check the API, PostgreSQL, Redis, and the
worker, run `dostack health` (or `curl localhost:4000/v1/health`); this
plumbing is deliberately not shown in the web app. Password reset emails appear
in the dev mailbox at http://localhost:3000/dev/mailbox.

To run agents, add `OPENAI_API_KEY` (and optionally `TYPESAFE_API_KEY` for
jev) to `.env` and restart `pnpm dev`. **Integrations** shows whether each
key works, which capabilities are available, and where to connect GitHub.
Create an agent, choose **Run**, and approve its actions as they come in.

From another terminal, log the CLI in through the browser:

```bash
cd cli
uv sync
uv run dostack auth login      # opens the browser; approve the code shown
uv run dostack auth status
uv run dostack workspace list
uv run dostack agent list
uv run dostack run create <agent-id> -o "Summarize my open PRs" --follow
uv run dostack approvals list
```

Let a machine do desktop and Claude Code work (outbound connection only):

```bash
uv run dostack runner register --name "My Mac"
uv run dostack runner start --root ~/code
```

Talk to your agents from any app with a shortcut (⌃⌥⌘D on a Mac, Ctrl+Alt+Space on Windows): run
`uv run dostack hotkey`, press it and say "Desktop agent, open my notes", or just what to do and DoStack picks
the agent (ADR 0016). In the web app the same shortcut, or "Talk to an agent" in ⌘K, does it too.

Runners work on macOS and Windows (ADR 0015). On Windows, desktop actions use the built-in Windows
PowerShell (no setup), and Claude Code needs its native installer (`claude.exe`).

Job applications and other browser work (ADR 0014) drive Google Chrome through Playwright. Give agents your
resume once, then ask any agent to apply ("apply to https://jobs.lever.co/acme/123"):

```bash
uv sync --extra browser          # on the runner machine (in development the worker has it already)
uv run dostack resume add ~/Documents/resume.pdf
```

To have agents work in your own Chrome (signed in, next to DoStack) instead of a separate window, open
`chrome://inspect/#remote-debugging` in Chrome, turn remote debugging on, and click **Allow** when Chrome asks.

Stop the infrastructure with `pnpm infra:down` (data volumes are kept).

## Checks

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm test:integration    # API + worker against real PostgreSQL/Redis (uses a separate <db>_test database)
pnpm format:check
(cd cli && uv run ruff check . && uv run mypy src tests && uv run pytest)
```

CI (`.github/workflows/ci.yml`) runs all of these, plus a gitleaks secret scan.

## DoStack for Mac

`pnpm --filter @agentos/desktop start` opens the Mac app against your local DoStack; press ⌃⌥⌘D anywhere to
talk to an agent from the notch. `pnpm --filter @agentos/desktop dist:mac` builds the `.dmg`. See
[apps/desktop/README.md](apps/desktop/README.md).

More detail: [docs/development.md](docs/development.md) ·
[docs/architecture.md](docs/architecture.md) · [docs/security.md](docs/security.md) ·
[cli/README.md](cli/README.md)

# dostack
