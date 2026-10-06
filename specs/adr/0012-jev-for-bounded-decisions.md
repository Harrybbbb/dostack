# ADR 0012: jev makes the bounded decisions inside DoStack's work

- Status: accepted
- Date: 2026-10-04

## Context

The product owner asked us to study open-source jev projects (the "20 open-source Jev projects" survey,
including Jev Codex Router, Jev Review, Winnow, Blink, Canny, agent-desktop and jev-ultrafast) and use what
fits to make DoStack more accurate and faster. These projects share one pattern: code holds the facts,
jev makes a narrow judgment between bounded options, and a generative model is used only for new text.

A real run showed what we were missing. "Review my open PRs for dual chat back end" was cancelled after
97.7 s without reviewing anything. gpt-5 took 55–58 s to make its first call. It then listed pull requests
in all 35 repositories one by one (~27 s) to find `duochat-app/duochat-backend`, the repository the
misheard words meant.

## Decisions

1. **Thinking tiers (Jev Codex Router).** The routing request also asks jev how much thinking the work
   needs (`runs/tiers.ts`). The answer is quick, careful or deep, and costs no extra round trip.
   - Quick steps use the fast action model, and only when jev is at least 0.7 sure.
   - Careful steps use `OPENAI_MODEL` as configured. This is the default, and what runs without jev.
   - Deep steps add reasoning effort `medium`.
   - Policy stays in code: GitHub review and Claude Code never drop to quick.
   - The tier is stored on the task, so a step keeps it across approvals and restarts.
   - On 12 varied requests jev graded 12 of 12 as expected.
2. **Find pull requests in one call (Blink).** `find_pull_requests` does this in a single call:
   - Code lists the account's repositories, its login and the pull requests (facts).
   - jev picks the repository from how the person named it (judgment).
   - Below 0.5 confidence the tool returns the closest repositories instead of guessing.
   - Without a project, it searches the person's own pull requests across all repositories.
   - On the real list of 35 repositories, jev matched 11 of 11 spoken names at ~360 ms each, including
     "dual chat back end" → `duochat-app/duochat-backend` (0.98). It correctly said "none" for a project the
     account doesn't have.
3. **Triage before review (Jev Review / Winnow).** `get_pull_request` asks one yes/no per file (up to 40,
   in parallel) on whether the file needs careful review, then orders the files by that answer. The diff
   budget (12k characters) is split by `diffWithinBudget` in this order:
   - whole diffs of careful files;
   - fair excerpts of careful files too big to fit;
   - other files only if there's room.

   On three real public PRs (fastify#7024, hono#5510, hono#5503), jev scored the logic files at 0.77–0.93
   and docs, tests and package metadata at 0.08–0.40. This took 0.37–0.73 s per PR. On hono#5503 the
   budget used to go to package and test files and never reached `http.ts`, the riskiest file. Now the
   review gets `handler.ts` and `conninfo.ts` in full plus an excerpt of `http.ts`.

4. **Judgments advise; they don't block (Canny).** jev's "was it accomplished?" check now runs after the run
   is marked finished, since it only writes an internal event. It judges the evidence (each action's
   summary and whether it succeeded), not only the summary text. Quick answers dropped from p50
   1.97–2.47 s to 1.26 s (gpt-5 everywhere vs jev tiers, 5 runs each).

## Not adopted (yet)

- **agent-desktop** (macOS accessibility tree as a bounded action space for any app). This is the right
  direction for "operate any app" beyond AppleScript. It is a new capability with a native binary and
  Accessibility permission, so it needs its own decision.
- **fast-jev-compaction**: DoStack's tool loops are short, so there is little history to compact today.
- **MCP wrappers** (typesafe-mcp, jev-mcp): DoStack calls jev directly through `DecisionModel`.

## Consequences

- jev now sees repository names and descriptions, file names and diff excerpts. It is the same provider
  that already routes runs, and nothing new is exposed to people: tool summaries stay plain ("Find your
  pull requests in dual chat back end").
- Files beyond the first 40 aren't triaged and keep GitHub's order, after the triaged ones.
- The end-to-end PR review flow wasn't re-run against a live account; each part was measured separately
  (live jev, real repository names, real public PRs).
