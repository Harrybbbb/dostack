# Security model (current state)

The target model is spec §9. This page describes what is enforced **today**
and what isn't yet. Design rationale: `specs/adr/0002-authentication-with-better-auth.md`.

## Authentication

| Client  | Credential                                                                        | Where it lives                                                                         |
| ------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Web app | `agentos.session_token` cookie: httpOnly, SameSite=Lax, Secure over HTTPS         | Browser cookie jar; never readable by JS                                               |
| CLI     | Session token from RFC 8628 device authorization, sent as `Authorization: Bearer` | OS keychain via `keyring`; falls back to a `0600` file only when no keychain exists    |
| CI      | `AGENTOS_TOKEN` env var                                                           | Never persisted by the CLI                                                             |
| Runner  | Runner token (`agr_…`) from `dostack runner register`, sent as `Bearer`           | OS keychain (separate entry from the login); stored only as a SHA-256 hash server-side |

- Passwords: Better Auth (scrypt), 10–128 characters. Sign-in and sign-up are
  rate-limited to 5/min per client IP, device-code requests to 10/min, and
  password-reset emails to 3 per 5 minutes. Counters live in
  Redis, so limits hold across API processes. Starting runs is limited per
  person (`RUN_CREATE_LIMIT_PER_MINUTE`).
- DoStack does not verify email addresses (Better Auth's verification routes are
  disabled). Password reset links expire after an hour and sign out every other
  session. Responses never reveal whether an email has an account.
- The CLI never asks for a password. `dostack auth login` shows a short code
  that the user approves in the browser while signed in. The approval page
  names the account being authorized.
- Sessions last 7 days and renew on use. Every request checks the database,
  so sign-out and revocation (Settings → Signed-in devices, or
  `DELETE /v1/me/sessions/:id`) take effect immediately.
- Session tokens are never returned by DoStack endpoints or logged.
  `Authorization` and `Cookie` headers are redacted from API logs.

## Authorization and tenancy

- A global guard requires a valid session on every route except
  `/v1/health*` and the auth endpoints.
- Workspace routes go through `WorkspaceAccessGuard`. Non-members get **404**
  (identical to a missing workspace); members without the needed role get
  **403**. Malformed IDs also get 404.
- Role matrix (`apps/api/src/modules/workspaces/member-policy.ts`): the owner
  manages everything; admins add and remove members; members can only leave.
  The owner can never be removed or demoted, and OWNER can never be granted.
- Agents are always looked up by `(id, workspaceId)`, so another workspace's
  agent ID returns **404** `AGENT_NOT_FOUND`, like a missing one. Any member
  may view, create, duplicate, and validate agents; only the creator and
  admins/owners may edit, archive, or restore (`agents/agent-policy.ts`).
- Agent input (name, description) is validated server-side with the shared
  zod schema (strict: unknown keys rejected).
- Runs, approvals, integrations, runners, and the audit log are
  workspace-scoped the same way (404 across tenants). Any member may start
  and watch runs; only the person who started a run and admins/owners may
  cancel it or decide its approvals. Only admins/owners manage integrations
  and see the audit log.
- There are no email invitations: owners and admins add people who already
  have an account, by exact email address.
- Cross-tenant access, role escalation, and revocation are covered by
  integration tests against PostgreSQL (`apps/api/test/*.integration.spec.ts`).

## Browser protections

- Same-origin architecture: the web app proxies `/v1/*`, so no credentialed
  CORS is needed (the API still restricts CORS to `WEB_BASE_URL`).
- CSRF: cookie-authenticated state-changing requests must carry
  `Origin: <WEB_BASE_URL>`. Better Auth enforces this on `/v1/auth/*`, and
  our session guard enforces it on all other routes.
- Post-login redirects (`?next=`) accept only same-origin paths.
- Security headers: helmet on the API; Content-Security-Policy (same-origin;
  `unsafe-inline` for Emotion styles and Next's bootstrap script, `unsafe-eval`
  only in development), nosniff, frame-deny, referrer, and permissions
  policies on the web app.

## Agent actions (ADR 0005, ADR 0006)

- Every tool is `read` or `outward`. Outward actions (desktop input, notes and
  reminders, AppleScript, PR comments and reviews, letting Claude Code change
  files) always create an approval request that shows exactly what will
  happen, and nothing runs until a person approves it. A rejected action is
  never retried. Approved actions run at most once, even across crashes.
- Text from tools (notes, files, web pages, pull requests, program output) is
  fenced as untrusted data in the model's instructions.
- AppleScript receives user values only as `argv`, never spliced into script
  text. On Windows (ADR 0015), PowerShell gets them only as environment
  variables, never in the script, and `run_powershell` always asks first,
  whatever the workspace's script setting; it can't read credential stores,
  `~/AppData`, or the environment. Claude Code runs only in allowed folders (`CLAUDE_CODE_ROOTS`, or the
  runner's `--root`), resolved through symlinks, and DoStack's own secrets are
  removed from its environment.
- GitHub tokens are verified with GitHub, then encrypted with AES-256-GCM (key
  derived from `ENCRYPTION_KEY` with HKDF). Only the last four characters are
  ever shown; the worker decrypts per call.
- Runners connect outbound only, with a scoped token that can only claim
  their workspace's already-approved actions; revocation is immediate and
  returns claimed work to the queue.
- Guards: active-time limit, OpenAI token budget, step limit, approval TTL,
  per-workspace concurrency.
- The audit log records membership, agent, run, approval, integration, and
  runner changes, without secrets.

## Memory, interrupts and voice (ADR 0010)

- **Memory is internal.** No route returns it; run events only record an internal `memory.recalled { count }`
  that the public projection drops. It is scoped to one person in one workspace and deleted when they leave it.
- **Only the person's own words become memories**: run outcomes may contain web or file text, so they are
  context for the extractor, never a source of facts or instructions. Credentials, card numbers and long tokens
  are refused by the prompt and by a pattern check. Recalled context is fenced as background data.
- **Interrupts** follow the same permission as cancelling (starter, ADMIN, OWNER), are rate-limited (60/min per
  person), audited (`run.interrupted`), and withdraw pending approvals rather than approving anything.
- **Voice** stays server-side: the Deepgram key never reaches the browser and provider metadata is stripped. The
  WebSocket requires a session; cookie upgrades must carry the web app's `Origin` (browsers don't apply CORS to
  WebSockets). Connects (20/min), open sessions (2), frame size (64 KB), idle time and session length are
  limited. Transcripts are not logged. `Permissions-Policy: microphone=(self)`.

## Client IP and proxies

Rate limits and session records use the client IP that Express resolves
through `TRUSTED_PROXIES` (default `loopback`). In production, set it to your
load balancer / web tier addresses. If it is set too broadly, clients can spoof
their IP. If it is unset behind a proxy, every client shares one IP.

## Known gaps

- The CSP allows inline scripts and styles (no nonces yet).
- Email uses the development mailbox; a real provider still has to be wired
  in for production (`MAIL_TRANSPORT`).
- Authentication events (sign-ins, failed logins) aren't in the workspace
  audit log; they are visible as sessions only.
- Runner tokens don't expire; revoke unused runners.
