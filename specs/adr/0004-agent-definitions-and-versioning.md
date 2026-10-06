# ADR 0004: Agent definitions, versioning, and catalogs

- Status: partly superseded by ADR 0005 (agents are a name + description; no per-agent config,
  catalogs, or validate endpoint). Decisions 1, 5, 6 and 8 still apply, with versions snapshotting the description.
- Date: 2026-10-01

## Context

Phase 2 adds reusable agent definitions (spec §5, §6, §7, §10A-B/C, §14).
Runs (Phase 3) must be able to explain exactly what configuration they
executed, even after the agent is edited. Configuration must be validated
identically by the API, the web editor, and (through the API) the CLI.

## Decisions

1. **Versioned snapshots.** `Agent` holds the current `instructions` and
   `config` plus `currentVersion`. Every change to instructions or config
   appends an immutable `AgentConfigVersion` row (`version`, `instructions`,
   `config`, `changes`). Renames and description edits do not create versions.
   Runs will reference `(agentId, version)`. Instructions are versioned with
   the config because they change behaviour as much as tools do.
2. **Config is JSONB validated by zod**, not columns. `agentConfigSchema`
   (`packages/contracts`) is the single definition: strict (unknown keys are
   rejected), defaulted, with catalog rules (model exists for provider,
   temperature support, unique known tools, harness prerequisites). The web
   editor runs the same schema client-side; the API returns field paths
   (`config.tools.1`) in 422 details so both map errors to the same fields.
3. **Static catalogs in contracts.** Models, harnesses, and the tool registry
   live in `agent-catalog.ts`. Phase 2 declares tools only; nothing executes.
   Responses use plain strings for catalog references so an agent saved under
   an older catalog still renders, and `POST …/validate` reports it as an
   error. The model list must be checked against provider docs before runs
   ship.
4. **PATCH replaces `config` whole.** Partial merges of nested config are
   ambiguous (e.g. removing a tool); clients send the full config they want.
   `expectedVersion` gives optimistic concurrency (409 `VERSION_CONFLICT`); the
   update also predicates on `currentVersion`, so concurrent saves can't both
   win even without it.
5. **Role rules.** Any member views, creates, duplicates, and validates.
   Editing, archiving, and restoring are limited to the agent's creator and
   workspace ADMIN/OWNER (`agent-policy.ts`). Responses carry `canEdit` so
   clients only offer allowed actions; the API still enforces them.
6. **Archive, never delete.** `DELETE` archives (idempotent) and blocks edits
   until restored. Versions are kept so past runs stay explainable.
7. **Approval policy is declarative.** `requiresApproval(policy, tool)` is a
   pure function shared by the editor summary and the future policy engine.
   High-risk tools always require approval under every policy.
8. **List sorting uses keyset cursors over (sort key, id)** with the sort
   embedded in the cursor. Name sorting uses a stored lower-cased `sortName`
   so A→Z is case-insensitive regardless of database collation.

## Consequences

- Adding a model or tool is a contracts change (mirror it in OpenAPI).
- Retiring a model never breaks reads; `validate` and the editor flag it.
- Runs in Phase 3 snapshot a version by reference; no config copying needed.
