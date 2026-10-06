# ADR 0005: Agents are described, not configured; OpenAI + jev runtime

- Status: accepted (supersedes ADR 0004 decisions 2, 3, 4 and 7)
- Date: 2026-10-01

## Context

The first Phase 2 build exposed a full configuration surface per agent (model,
tool allowlist, coding harness, approval policy, limits). The product owner
clarified the intended product:

- An agent is created from **a name and a description** only.
- Agents do the work through **built-in platform capabilities**, chosen from
  the description at run time, for example:
  - **Desktop**: operate apps on the user's computer ("open Notes and create a
    note about …").
  - **GitHub**: when GitHub is connected, review pull requests and post
    comments.
  - **Claude Code**: DoStack never writes code itself. It starts Claude Code,
    gives it prompts, follows what it does, and reviews the result.
- The runtime uses **OpenAI** and **jev**, TypeSafe's System One model
  (`jev-latest`, `TYPESAFE_API_KEY`, https://docs.typesafe.ai). System One is a
  decision layer, not a text generator: it answers typed questions (yes/no
  "Noul", "Choice", "Score") with probabilities and a confidence.

## Decisions

1. **Agent = name + description.** No model, tools, harness, approval, or limit
   fields in the API, web, or CLI. The description is what drives behaviour,
   so each description change appends an `AgentVersion`; renames don't. Runs
   will record `(agentId, version)`.
2. **Capabilities are inferred, not granted per agent.** At run time the
   platform decides which built-in capability a task needs from the agent's
   description and the run's objective (a natural fit for a jev `Choice`).
3. **Division of labour.** OpenAI produces text and drives tools (computer
   use, GitHub actions, prompts for Claude Code). jev makes the structured,
   confidence-scored judgments: routing to a capability, whether an action is
   outward/irreversible, whether Claude Code's work meets the request, when to
   escalate to the user. Low confidence escalates to a person.
4. **Built-in approval rule, not a setting.** Reading and observing are
   automatic. Outward or irreversible actions (posting PR comments, typing or
   clicking on the desktop, letting Claude Code change files, anything sent to
   an external service) wait for the user's approval. This replaces the
   per-agent approval policy.
5. **Desktop work needs a process on the user's machine.** Desktop control
   cannot run in a hosted worker. For local development the worker already runs
   on the user's Mac; hosted use needs the local runner (spec Phase 7) earlier
   than planned. Decide this when Phase 3 is planned.
6. Kept from ADR 0004: archive instead of delete, role rules (creator +
   ADMIN/OWNER edit), optimistic concurrency with `expectedVersion`, keyset
   cursors that embed the sort, case-insensitive `sortName`.

## Consequences

- The `validate` endpoint and `dostack agent validate` are removed: with no
  configuration there is nothing to validate before a run.
- Phase 3 must define the capability interface (desktop, GitHub, Claude Code),
  the OpenAI and System One clients, and the approval flow.
- Spec §5 (AgentConfig), §8 (harness/tool registry per agent), and §10A-C
  (guided multi-step editor) are superseded where they conflict with this ADR.
