# ADR 0008: Local actions run without approval; faster runs

- Status: accepted (amends ADR 0005's "outward actions always need approval")
- Date: 2026-10-02

## Context

Testing a desktop agent ("open Notes and write a brief about cows"), the
product owner was asked to approve twice (opening Notes, then creating the
note) and the run took 1:30. They asked that such actions not need approval,
and that runs be faster.

Time went to: a 3-step plan for a single-capability request (24s of planning,
then a separate tool loop per step and a summary call), gpt-5 at its default
reasoning effort on every call, and two approval waits.

## Decisions

- **Three effects instead of two.** `read` (looks only), `local` (only adds or
  opens something on the user's own machine: open an app, create a note or a
  reminder; nothing leaves the machine, nothing is overwritten or deleted) and
  `outward` (risky or beyond the machine: arbitrary AppleScript, GitHub
  comments/reviews, Claude Code changing code). `read` and `local` run
  automatically and appear in the activity log; `outward` still parks the run
  until a person approves the exact action.
- **Restart safety covers `local` too.** Any non-read action is marked before
  it runs, so a worker restart never silently repeats it (no duplicate notes).
- **Speed.**
  - `OPENAI_REASONING_EFFORT` (default `low`) is sent to OpenAI reasoning
    models (`gpt-5*`, `o*`) only; other models and local servers get nothing.
  - A plan whose steps all use one capability runs as a single task (one tool
    loop, no summary call). Plans only split across capabilities.
  - The planner is told to use as few steps as possible and not to add steps
    just to open an app; the desktop instructions say the same.

## Consequences

- New tools must pick an effect deliberately. `local` is only for additive,
  on-device actions; anything that deletes, overwrites, sends, posts, or runs
  arbitrary code is `outward`.
- A General question now completes in about 8s and a read-only desktop task in
  about 5s locally (measured with gpt-5 at `low`).

## Amendment (2026-10-02): web/media tools, honest reporting, trusted scripts

"Play galat karam on YouTube in Chrome" made the agent write an AppleScript
(approval needed) that tried to click the first result with Chrome's
"execute javascript" — which Chrome blocks unless "Allow JavaScript from Apple
Events" is enabled — so nothing played, yet the agent said it did.

- New `local` tools: `open_url` (http/https only, default or named browser)
  and `play_youtube` (reads the first result from YouTube's search page and
  opens its watch URL; falls back to opening the search page and says so).
  Both exist in the worker and the Python runner; a test keeps the worker's
  desktop tools and `RUNNER_TOOLS` identical.
- Reporting: tools return what actually happened, a script without output says
  its effect isn't confirmed, and the desktop instructions forbid claiming
  results a tool didn't show.
- `Workspace.autoApproveScripts` (owner-only, default off, audited as
  `workspace.settings_changed`): when on, tools marked `ownerCanTrust`
  (only `run_applescript`) run without asking and log that they did. GitHub
  posts and Claude Code changes always ask. Settings → Workspace → Agent
  permissions.
