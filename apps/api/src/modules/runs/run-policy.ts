import { type WorkspaceMembership } from "../workspaces/workspace-access.guard";

/**
 * Any member may start a run and watch any run in the workspace. Cancelling a
 * run and deciding its approvals is limited to whoever started it and
 * workspace admins/owners.
 */
export function canManageRun(actor: Pick<WorkspaceMembership, "userId" | "role">, createdById: string | null): boolean {
  if (actor.role === "OWNER" || actor.role === "ADMIN") return true;
  return createdById !== null && createdById === actor.userId;
}
