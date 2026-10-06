import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import { type WorkspaceMembership, type WorkspaceRequest } from "./workspace-access.guard";

/** The caller's verified membership in `:workspaceId`. Requires WorkspaceAccessGuard. */
export const CurrentMembership = createParamDecorator((_: unknown, ctx: ExecutionContext): WorkspaceMembership => {
  const membership = ctx.switchToHttp().getRequest<WorkspaceRequest>().membership;
  if (!membership) throw new Error("CurrentMembership used on a route without WorkspaceAccessGuard");
  return membership;
});
