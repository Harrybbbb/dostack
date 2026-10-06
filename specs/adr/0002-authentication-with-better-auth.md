# ADR 0002: Authentication with Better Auth; tenancy owned by DoStack

- Status: accepted
- Date: 2026-10-01

## Context

Phase 1 needs web sign-in, CLI login without passwords, revocable tokens,
workspaces, and per-workspace authorization (spec §6, §9, §14). The product
owner chose Better Auth (1.7.x).

## Decisions

1. **Better Auth runs inside the NestJS API** at `/v1/auth/*`, mounted with
   `toNodeHandler` before Nest's JSON body parser (Better Auth reads raw
   bodies). The API stays the single source of truth for identity and
   authorization (spec §2 runtime boundaries).
2. **Better Auth owns identity; DoStack owns tenancy.** Users, sessions,
   accounts, verifications, and device codes are Better Auth tables (exact
   field names, mapped to snake_case tables). Workspaces and memberships are
   our own Prisma models and `WorkspacesService`, not Better Auth's
   organization plugin. Tenancy rules (404-for-non-members, the role
   matrix, ownership invariants) are core domain logic we need to control,
   test, and evolve with agents and runs.
3. **CLI login is RFC 8628 device authorization** (Better Auth
   `deviceAuthorization` plugin, `client_id=agentos-cli`). The spec's
   `/v1/auth/cli/device/start|poll` map to `/device/code|token`. The issued
   `access_token` is an ordinary Better Auth session token, used through the
   `bearer` plugin, so CLI logins are listed, revocable, and expire like web
   sessions.
4. **No token ever reaches browser JavaScript.** Better Auth's
   `/list-sessions` and `/revoke-session*` routes are disabled because they
   need raw tokens in the browser. Our `/v1/me/sessions` lists sessions
   without tokens and revokes them by id. The web app does not ship the
   Better Auth client; it calls the five auth endpoints it needs through its
   own fetch wrapper.
5. **Same-origin browser traffic.** Next.js rewrites `/v1/*` to the API, so
   session cookies are first-party (`httpOnly`, `SameSite=Lax`,
   prefix `dostack`). In production, an edge proxy that routes `/v1` to the
   API on the same origin works equally well.
6. **CSRF.** Better Auth's origin check is forced on in all environments
   (it is otherwise skipped when `NODE_ENV=test`, which would leave
   production behaviour untested). Our session guard additionally requires
   `Origin` to equal the web origin for cookie-authenticated
   POST/PATCH/DELETE on Nest routes. Bearer clients are unaffected.
7. **Immediate revocation.** `session.cookieCache` is disabled, so every
   request checks the session row; sign-out and revocation take effect on the
   next request. Revisit with Redis secondary storage if session lookups
   become a hotspot.
8. **Client IP for rate limits** comes from Express `trust proxy`
   (`TRUSTED_PROXIES`, default `loopback`). A middleware rewrites
   `X-Forwarded-For` to the single resolved IP before Better Auth sees it.
   Without this, Better Auth falls back to one shared rate-limit bucket per
   path, letting one client lock everyone out of sign-in.
9. **Module system.** Better Auth is ESM-only; the API stays CommonJS and
   loads it via Node's `require(esm)` (Node ≥ 22.12) with TypeScript
   `module: NodeNext`.

## Consequences

- Email verification and password reset are off until outbound email exists
  (documented in `docs/security.md`). Adding members works only for existing
  accounts; invitations come with email.
- Better Auth's built-in rate limiter uses in-memory storage, so limits are
  per API process. Phase 6 should move it to Redis.
- Upgrading Better Auth requires re-checking the disabled paths, the
  origin-check behaviour, and the device-plugin schema (the integration tests
  cover all three).
