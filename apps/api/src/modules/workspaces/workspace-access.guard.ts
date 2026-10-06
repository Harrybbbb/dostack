import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
  SetMetadata,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { type WorkspaceRole } from "@agentos/contracts";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { type AuthenticatedRequest } from "../auth/auth.decorators";

const REQUIRED_ROLES = "agentos:workspaceRoles";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WorkspaceMembership {
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
}

export type WorkspaceRequest = AuthenticatedRequest & { membership?: WorkspaceMembership };

/** Restricts a workspace-scoped route to the given roles (membership is always required). */
export const RequireRole = (...roles: WorkspaceRole[]) => SetMetadata(REQUIRED_ROLES, roles);

export function workspaceNotFound(): NotFoundException {
  return new NotFoundException({ code: "WORKSPACE_NOT_FOUND", message: "Workspace not found." });
}

/**
 * Verifies the caller belongs to `:workspaceId` before any handler runs.
 * Non-members get 404, identical to a missing workspace, so workspace IDs
 * cannot be probed. Members lacking a required role get 403.
 */
@Injectable()
export class WorkspaceAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<WorkspaceRequest>();
    const userId = req.auth?.user.id;
    const workspaceId = req.params.workspaceId;
    if (!userId) throw new Error("WorkspaceAccessGuard requires the session guard to run first");
    if (typeof workspaceId !== "string" || !UUID.test(workspaceId)) throw workspaceNotFound();

    const member = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { role: true },
    });
    if (!member) throw workspaceNotFound();

    const required = this.reflector.getAllAndOverride<WorkspaceRole[] | undefined>(REQUIRED_ROLES, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (required && !required.includes(member.role)) {
      throw new ForbiddenException({
        code: "INSUFFICIENT_ROLE",
        message: `This action requires the ${required.join(" or ")} role in this workspace.`,
      });
    }

    req.membership = { workspaceId, userId, role: member.role };
    return true;
  }
}
