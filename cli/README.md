# DoStack CLI

Give your DoStack agents work from the terminal. It is a pure API client: it
never talks to PostgreSQL or Redis directly.

## Quick start

```bash
dostack auth login     # approve a short code in the web app
dostack do             # pick an agent, say what to do, watch it work
```

In a terminal, `dostack do` opens a **full-screen dashboard** (built on Rich):

```
╭──────────────────────────────────────────────────────────────────────────╮
│ ⠏ Waiting for your approval  Desktop agent  Note lunch     1/2 steps  0:05 │
╰──────────────────────────────────────────────────────────────────────────╯
╭─ Run ───────────────────╮╭─ Activity ─────────────────────────────────────╮
│ Steps                   ││ ╭─ ! Needs your approval ─────────────────────╮ │
│ ✓ Draft the note        ││ │ Run this AppleScript        a approve  r … │ │
│ ▸ Create it in Notes    ││ ╰─────────────────────────────────────────────╯ │
│                         ││ 17:30 ◆ Using Desktop, 91% sure                 │
╰─────────────────────────╯╰─────────────────────────────────────────────────╯
 a approve   r reject   l later   ↑↓ scroll
```

- **Agents** on the left (↑↓, `/` to filter, last run status), details and
  recent runs on the right. Enter gives the selected agent a task.
- **Live run**: steps on the left, activity on the right, a header with the
  state, elapsed time and step count. `c` cancels, `b` goes back (the run keeps
  going), PgUp/PgDn scroll.
- **Approvals** appear as a card: `a` approve, `r` reject (with an optional
  note), `l` later. Opening apps and adding notes/reminders never ask.
- **Result** card at the end; Enter gives the same agent another task. When you
  quit, a recap of the last run stays in your terminal.

`--inline` keeps the scrolling (non full-screen) version, which is also used
automatically in small terminals:

- **Pickers** for the workspace and the agent: ↑↓ to move, type to filter,
  Enter to choose, Esc to cancel.
- **A live run view**: events stream by with icons, while a status bar shows a
  spinner, the state, elapsed time and plan steps (✓ done, ▸ working).
- **Approvals as a card** showing exactly what will happen, with
  **Approve / Reject / Later** (←→ or the first letter). Rejecting can carry a
  note for the agent.
- **A result card** (green when it succeeded, red when it failed) with the
  agent's summary. Ctrl+C stops watching and asks whether to cancel the run.

When output isn't a terminal (pipes, CI), it prints plain lines instead.
Everything can be passed directly too:

```bash
dostack do "PR reviewer" "Review the open pull requests in acme/api"
dostack do 2 "Note that lunch is at noon" --no-watch
```

The agent is a list number, a name (or unique start of one), or an ID. Running
plain `dostack` in a terminal opens the same flow.

## Setup

Requires [uv](https://docs.astral.sh/uv/) and Python 3.12+ (uv installs it if needed).

```bash
cd cli
uv sync
uv run dostack --help
```

## Commands

| Command | What it does |
| --- | --- |
| `dostack do [AGENT] [TASK] [--no-watch]` | Picks an agent, starts it on a task, follows it live and asks about approvals inline. Prompts for whatever is missing. |
| `dostack hotkey [--keys KEYS]` | Talk to your agents from any app: press ⌃⌥⌘D (Mac) or Ctrl+Alt+Space (Windows) and say "Desktop agent, open my notes", or just what to do and DoStack picks the agent. A small panel shows what happens; press again to stop. `--keys ctrl+alt+cmd+k` picks another shortcut and remembers it. |
| `dostack auth login [--no-browser]` | Logs in through your browser (device authorization). You approve a short code while signed in to the web app. The CLI never sees your password. |
| `dostack auth status [--json]` | Shows who you're logged in as and where the token is stored. Exits `1` when logged out or the session was revoked. |
| `dostack auth logout` | Revokes this CLI session on the server and deletes the local token. |
| `dostack workspace list [--json]` | Lists your workspaces; `*` marks the default. |
| `dostack workspace use <slug>` | Sets the default workspace. |
| `dostack agent list [--archived] [--search TEXT] [--json]` | Lists agents in the workspace, most recently edited first. |
| `dostack agent get <id> [--json]` | Shows an agent and what it does. |
| `dostack agent create --name NAME (-d TEXT \| -f FILE) [--json]` | Creates an agent from a name and a description of its job. `-f -` reads the description from stdin. Validation errors are listed per field. |
| `dostack agent archive <id> [--json]` | Archives an agent (restore it from the web app). |
| `dostack run create <agent-id> -o TEXT [--follow] [--json]` | Starts a run (with an idempotency key) and optionally streams its events until it finishes. |
| `dostack run list [--status all\|active\|waiting] [--json]` | Recent runs, newest first. |
| `dostack run get <run-id> [--json]` | A run's status, result, and steps. |
| `dostack run logs <run-id> [--follow] [--json]` | Prints events; `--follow` streams over SSE and reconnects from the last event. Ctrl+C stops following and only cancels the run if you confirm. |
| `dostack run cancel <run-id>` | Cancels a run (queued/waiting runs stop now, running ones at their next step). |
| `dostack approvals list [--all]` / `approve <id>` / `reject <id> [--note TEXT]` | Shows exactly what agents want to do and decides it. |
| `dostack health [--json]` | Checks the API, PostgreSQL, Redis, and worker heartbeats. Exits `1` when down or unreachable. |
| `dostack config show [--json]` / `config set api-url URL` | Shows or changes local configuration. |
| `dostack --version` | Prints the CLI version. |

**Advanced: runners** (hidden from `--help`). When DoStack is hosted somewhere
else, a runner lets your own Mac or Windows PC do the desktop and Claude Code work:
`dostack runner register`, `dostack runner start [-c desktop|claude-code] [--root DIR]`,
`dostack runner list|revoke|forget`. Claude Code only works inside `--root` folders.
Running DoStack locally doesn't need one.

All API commands accept `--api-url`. Agent commands use the default workspace
(`dostack workspace use`), or the only one you belong to; override with
`--workspace/-w SLUG`, as do run, approval, and runner commands.

## Tokens

- Stored in the OS keychain (macOS Keychain, Windows Credential Locker, Secret
  Service), keyed by API URL. When no keychain is available (headless Linux,
  containers), they go to `credentials.json` next to the config file with
  `0600` permissions. Force a backend with `AGENTOS_TOKEN_STORE=keyring|file`.
- For CI, set `AGENTOS_TOKEN`. It is read but never written to disk.
- Runner tokens are stored separately (keychain entry `runner:<api url>`), or
  read from `AGENTOS_RUNNER_TOKEN`. The API stores only their hash.
- Tokens are never printed. Revoke a lost machine's login from the web app
  under Settings → Signed-in devices.

## Configuration

The API URL resolves in this order: `--api-url` flag → `AGENTOS_API_URL` env
var → config file → `http://localhost:4000`.

The config file is `$AGENTOS_CONFIG_HOME/config.toml`, else
`$XDG_CONFIG_HOME/agentos/config.toml`, else `~/.config/agentos/config.toml`.
It is written with `0600` permissions and holds `api_url` and the default
`workspace`, never credentials.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success (including a `degraded` health status) |
| `1` | API error, network failure, not logged in, login denied/expired, or platform `down` |
| `2` | Invalid usage or configuration value |
| `130` | Login cancelled with Ctrl+C |

## Development

```bash
uv run pytest          # tests
uv run ruff check .    # lint
uv run ruff format --check .
uv run mypy src tests  # strict type checking
```
