import { type WorkspaceMembership } from "../workspaces/workspace-access.guard";

/**
 * Who may change an agent definition. Any member can view, create, and
 * duplicate agents (and, from Phase 3, run them). Editing, archiving, and
 * restoring are limited to the agent's creator and workspace admins/owners,
 * so members can't rewrite each other's agents.
 */
export function canEditAgent(actor: Pick<WorkspaceMembership, "userId" | "role">, createdById: string | null): boolean {
  if (actor.role === "OWNER" || actor.role === "ADMIN") return true;
  return createdById !== null && createdById === actor.userId;
}
