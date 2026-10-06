# ADR 0013: Google Calendar and Gmail integrations

- Status: accepted
- Date: 2026-10-04

## Context

The product owner asked for Google Calendar and Gmail, using a Google OAuth "Web application" client they
created (project `dostack-510614`, origin `http://localhost:3000`). GitHub works with a pasted token. Google
has no equivalent people can paste, so these need the OAuth authorization-code flow.

## Decisions

- **Two integrations, each with its own page and sign-in** (`/integrations/google-calendar`,
  `/integrations/gmail`), per the "each service on its own page" rule. Each asks only for its own scopes
  plus `openid email`, which is used to show "Acting as …":
  - Calendar: `calendar.events`.
  - Gmail: `gmail.readonly` and `gmail.compose` (drafts and send).
- **The API does OAuth; the browser never sees the secret.**
  - `POST /v1/workspaces/:id/integrations/:service/authorize` (owner or admin) stores a one-time state in
    Redis for 10 minutes: workspace, user, service and PKCE verifier. It returns Google's consent URL with
    `access_type=offline` and `prompt=consent`, so Google issues a refresh token.
  - Google redirects to `WEB_BASE_URL/v1/integrations/google/callback`, which the web app proxies to the API.
  - The callback consumes the state atomically (`GETDEL`). It requires the same signed-in person, who must
    still be an owner or admin, then exchanges the code with the verifier.
  - A connection missing a required scope is refused and revoked. People can untick scopes on Google's
    screen.
  - The refresh token is stored encrypted like GitHub tokens (`integrations.encryptedToken`). The person is
    sent back to the service's page with `?google=<result code>`.
  - Disconnecting (and reconnecting) revokes the old grant at Google.
- **The worker refreshes access tokens itself** (`capabilities/google/google-client.ts`).
  - It needs `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` too.
  - Tokens are cached until shortly before they expire.
  - `invalid_grant` marks the integration as not working, so the page says to reconnect. A rejected client
    is reported as a setup problem instead, without blaming the connection.
- **Two capabilities, so routing and planning can combine them with the others:**
  - **CALENDAR**, always on the primary calendar, in its own time zone:
    - Run at once: `list_events` and `find_free_time` (read; code computes the free time) and
      `create_event` (local: own calendar, no guests, `sendUpdates=none`).
    - Wait for approval (outward): `invite_to_event`, `reschedule_event`, `cancel_event`. Before changing an
      event, code checks its title matches what the approval showed and that the person organizes it.
  - **EMAIL**:
    - Run at once: `search_email` and `read_email` (read; email text is marked as data from its sender) and
      `draft_email` (local: lands in Drafts, nothing is sent).
    - Waits for approval: `send_email` (outward). Messages are built in code as UTF-8 MIME. Addresses are
      validated and subjects can't contain line breaks, so no header injection. Replies keep the thread.
- Approvals show To, Cc, Subject, When, Guests and Where. Every agent's instructions now include the current
  date and time, which calendar and email requests constantly need.

- **Amended (same day, product owner's call): calendar actions never ask for approval.** People ask for
  these actions themselves ("schedule a meeting with …"), so approving them only repeated the request.
  `invite_to_event`, `reschedule_event` and `cancel_event` are `local`, like `create_event`. The safety
  checks that stay are in code: a move or cancel only touches the event whose title the person named, and
  only one they organize. Sending email still waits for approval.

## Google Cloud setup (once per OAuth client)

- **APIs:** enable the Google Calendar API and the Gmail API.
- **OAuth client:**
  - Authorized JavaScript origin: `http://localhost:3000`.
  - Authorized redirect URI: `http://localhost:3000/v1/integrations/google/callback` (in production,
    `<WEB_BASE_URL>/v1/integrations/google/callback`).
- **Consent screen (Data access):** add the scopes `openid`, `.../auth/userinfo.email`,
  `.../auth/calendar.events`, `.../auth/gmail.readonly` and `.../auth/gmail.compose`.
- **Testing mode:**
  - Add the people who will connect as test users.
  - Google shows an "unverified app" warning.
  - Refresh tokens expire after 7 days, so people reconnect weekly.
  - Gmail's scopes are "restricted": publishing for everyone needs Google's verification (and a security
    assessment).

## Consequences

- Connecting needs the browser session that started it. A link opened in another browser is "expired".
- jev routes requests to CALENDAR or EMAIL through the capability descriptions. There is no fast path for them
  yet.
- Calendar and Gmail calls go from the worker to Google; local runners aren't involved (as with GitHub).
