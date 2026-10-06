# Development guide

## Environment

There is one `.env` at the repository root (copied from `.env.example`). The API
and worker find it by walking up from their working directory; Next.js and
Prisma load it explicitly. Variables already set in the environment always
win, so deployments never need the file.

Each runtime validates its variables with zod at startup and exits with the
names (never values) of anything missing or malformed:

| Runtime           | Required                                                                                      | Optional (default)                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API               | `DATABASE_URL`, `REDIS_URL`, `BETTER_AUTH_SECRET` (≥ 32 chars), `ENCRYPTION_KEY` (≥ 32 chars) | `API_PORT` (4000), `WEB_BASE_URL` (http://localhost:3000), `TRUSTED_PROXIES` (loopback), `AUTH_RATE_LIMIT_ENABLED` (true), `MAIL_TRANSPORT` (dev), `GITHUB_API_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (WEB_BASE_URL + /v1/integrations/google/callback), `RUN_CREATE_LIMIT_PER_MINUTE` (30), `LOG_LEVEL` (info), `NODE_ENV`                                                                                  |
| Worker            | `REDIS_URL`, `DATABASE_URL`                                                                   | `OPENAI_API_KEY`, `OPENAI_MODEL` (gpt-5), `OPENAI_ACTION_MODEL` (gpt-4.1, desktop steps), `OPENAI_BASE_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TYPESAFE_API_KEY`, `TYPESAFE_MODEL` (jev-latest), `ENCRYPTION_KEY`, run limits (`RUN_*`, `WORKSPACE_MAX_ACTIVE_RUNS`, `APPROVAL_TTL_HOURS`, `EVENT_RETENTION_DAYS`), `WORKER_LOCAL_EXECUTION`, `CLAUDE_CODE_*`, `ANTHROPIC_API_KEY`, `WORKER_ID` — all documented in `.env.example` |
| Web               | `API_INTERNAL_URL` (where the Next.js server proxies `/v1/*`)                                 |                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| CLI               | none                                                                                          | `AGENTOS_API_URL`, `AGENTOS_TOKEN` (CI), `AGENTOS_RUNNER_TOKEN`, `AGENTOS_CONFIG_HOME`, `AGENTOS_TOKEN_STORE` (`keyring`/`file`)                                                                                                                                                                                                                                                                                                              |
| Integration tests | `DATABASE_URL`                                                                                | `TEST_DATABASE_URL` (API; default `<db>_test`), `WORKER_TEST_DATABASE_URL` (worker; default `<db>_worker_test`)                                                                                                                                                                                                                                                                                                                               |

In production the API refuses the example `BETTER_AUTH_SECRET` and
`ENCRYPTION_KEY`, the dev mailbox, and disabling auth rate limiting.

Without `OPENAI_API_KEY`, runs fail immediately with a message saying so.
Without (or with a rejected) `TYPESAFE_API_KEY`, OpenAI routes runs and the
jev checks are skipped. `GET /v1/runtime` (or the worker logs) shows what the
providers said about each key; this is deliberately not shown in the web app. Password reset emails appear at
http://localhost:3000/dev/mailbox while `MAIL_TRANSPORT=dev`.

## Common tasks

| Task                           | Command                                                                   |
| ------------------------------ | ------------------------------------------------------------------------- |
| Run everything                 | `pnpm dev`                                                                |
| Run one app                    | `pnpm --filter @agentos/api dev` (or `worker`, `web`)                     |
| Unit tests                     | `pnpm test`                                                               |
| Integration tests (real infra) | `pnpm infra:up && pnpm test:integration`                                  |
| Format                         | `pnpm format`                                                             |
| Prisma CLI                     | `pnpm --filter @agentos/db prisma <command>`                              |
| New migration                  | `pnpm --filter @agentos/db db:migrate:dev --name <x>`                     |
| Run this machine as a runner   | `cd cli && uv run dostack runner register && uv run dostack runner start` |

## Testing conventions

- TypeScript tests use Vitest. API and worker tests use `unplugin-swc` so Nest
  decorator metadata works.
- Tests named `*.integration.spec.ts` run only with `AGENTOS_INTEGRATION=1`
  (set by `pnpm test:integration`, via `vitest --mode integration`, so it works on Windows too) and need PostgreSQL and Redis. The API uses
  `<db>_test` and the worker `<db>_worker_test` (so the two suites can run in
  parallel); both are created and migrated automatically and truncated between
  tests, and the helpers refuse to truncate any other database.
- Worker engine tests drive the real `RunEngine` against PostgreSQL with
  scripted fake models; capability tests use fake `claude` binaries and fake
  GitHub/fetch, never real providers.
- Web component tests use Testing Library with jsdom and stub `fetch`.
- CLI tests use `httpx.MockTransport`, and each test gets an isolated config dir.

## Conventions

- Conventional commits (`feat:`, `fix:`, `chore:` …).
- Nest code must not use `import type` for injected classes: it erases the
  runtime reference that DI needs.
- The web app never calls `fetch` directly from components. API calls go
  through `src/lib/api/client.ts` (same-origin `/v1`) and feature hooks under
  `src/features/*/api`. A 401 from any query sends the user to sign in.
- UI colors, radii, and motion come from `apps/web/src/theme/tokens.ts`.
  Don't use ad-hoc hex values in components.
- When the HTTP contract changes, update `specs/openapi.yaml`,
  `packages/contracts`, and `cli/src/agentos_cli/api/models.py` together.
