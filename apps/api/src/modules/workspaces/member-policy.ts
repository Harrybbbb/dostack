import { type WorkspaceRole } from "@agentos/contracts";

/**
 * Who may change membership. Pure functions so the rules are unit-tested
 * independently of HTTP and the database. Ownership is never granted,
 * changed, or removed through these paths (ownership transfer is a separate,
 * future flow).
 */
export function canAddMember(actor: WorkspaceRole, role: Exclude<WorkspaceRole, "OWNER">): boolean {
  if (actor === "OWNER") return true;
  if (actor === "ADMIN") return role === "MEMBER";
  return false;
}

export function canChangeRole(actor: WorkspaceRole, target: WorkspaceRole): boolean {
  return actor === "OWNER" && target !== "OWNER";
}

export function canRemoveMember(
  actor: { userId: string; role: WorkspaceRole },
  target: { userId: string; role: WorkspaceRole },
): boolean {
  if (target.role === "OWNER") return false;
  if (actor.userId === target.userId) return true; // leaving
  if (actor.role === "OWNER") return true;
  if (actor.role === "ADMIN") return target.role === "MEMBER";
  return false;
}
