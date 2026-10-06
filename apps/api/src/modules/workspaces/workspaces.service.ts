import { randomBytes } from "node:crypto";
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  type AddMemberRequest,
  type CreateWorkspaceRequest,
  type Page,
  type PageQuery,
  slugify,
  type UpdateMemberRequest,
  type UpdateWorkspaceRequest,
  type Workspace,
  type WorkspaceMember,
  type WorkspaceRole,
} from "@agentos/contracts";
import { Prisma } from "@agentos/db";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { decodeCursor, toPage } from "../../common/pagination";
import { AuditService } from "../audit/audit.service";
import { canAddMember, canChangeRole, canRemoveMember } from "./member-policy";
import { type WorkspaceMembership, workspaceNotFound } from "./workspace-access.guard";

const SLUG_ATTEMPTS = 5;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function insufficientRole(message: string): ForbiddenException {
  return new ForbiddenException({ code: "INSUFFICIENT_ROLE", message });
}

@Injectable()
export class WorkspacesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async listForUser(userId: string, page: PageQuery): Promise<Page<Workspace>> {
    const cursor = page.cursor ? decodeCursor(page.cursor) : undefined;
    const rows = await this.prisma.workspaceMember.findMany({
      where: {
        userId,
        ...(cursor && {
          OR: [
            { createdAt: { gt: cursor.createdAt } },
            { createdAt: cursor.createdAt, workspaceId: { gt: cursor.id } },
          ],
        }),
      },
      include: { workspace: true },
      orderBy: [{ createdAt: "asc" }, { workspaceId: "asc" }],
      take: page.limit + 1,
    });
    return toPage(
      rows,
      page.limit,
      (row) => ({ createdAt: row.createdAt, id: row.workspaceId }),
      (row) => toWorkspace(row.workspace, row.role),
    );
  }

  async get(membership: WorkspaceMembership): Promise<Workspace> {
    const workspace = await this.prisma.workspace.findUnique({ where: { id: membership.workspaceId } });
    if (!workspace) throw workspaceNotFound();
    return toWorkspace(workspace, membership.role);
  }

  /** Owner-only settings. Recorded in the audit log with the old and new value. */
  async update(actor: WorkspaceMembership, request: UpdateWorkspaceRequest): Promise<Workspace> {
    if (actor.role !== "OWNER") throw insufficientRole("Only the workspace owner can change these settings.");
    const before = await this.prisma.workspace.findUnique({ where: { id: actor.workspaceId } });
    if (!before) throw workspaceNotFound();
    const workspace = await this.prisma.workspace.update({
      where: { id: actor.workspaceId },
      data: { autoApproveScripts: request.autoApproveScripts },
    });
    if (before.autoApproveScripts !== workspace.autoApproveScripts) {
      await this.audit.record({
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        action: "workspace.settings_changed",
        targetType: "workspace",
        targetId: actor.workspaceId,
        metadata: { autoApproveScripts: workspace.autoApproveScripts },
      });
    }
    return toWorkspace(workspace, actor.role);
  }

  /**
   * Creates a workspace with the caller as OWNER in one transaction. An
   * explicit slug that is taken is a conflict; a derived slug gets a suffix.
   */
  async create(userId: string, request: CreateWorkspaceRequest): Promise<Workspace> {
    const base = request.slug ?? slugify(request.name);
    for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt++) {
      const slug = attempt === 0 ? base : `${base.slice(0, 40)}-${randomBytes(3).toString("hex")}`;
      try {
        const workspace = await this.prisma.$transaction(async (tx) => {
          const created = await tx.workspace.create({ data: { name: request.name, slug, ownerId: userId } });
          await tx.workspaceMember.create({ data: { workspaceId: created.id, userId, role: "OWNER" } });
          return created;
        });
        await this.audit.record({
          workspaceId: workspace.id,
          actorId: userId,
          action: "workspace.created",
          targetType: "workspace",
          targetId: workspace.id,
          metadata: { name: workspace.name },
        });
        return toWorkspace(workspace, "OWNER");
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        if (request.slug) {
          throw new ConflictException({ code: "SLUG_TAKEN", message: `The slug "${request.slug}" is already in use.` });
        }
      }
    }
    throw new ConflictException({ code: "SLUG_TAKEN", message: "Could not find a free slug. Choose one explicitly." });
  }

  /** The workspace every new account starts with. */
  createPersonal(user: { id: string; name: string }): Promise<Workspace> {
    const first = user.name.trim().split(/\s+/)[0] || "My";
    return this.create(user.id, { name: `${first.slice(0, 50)}'s workspace` });
  }

  async listMembers(workspaceId: string, page: PageQuery): Promise<Page<WorkspaceMember>> {
    const cursor = page.cursor ? decodeCursor(page.cursor) : undefined;
    const rows = await this.prisma.workspaceMember.findMany({
      where: {
        workspaceId,
        ...(cursor && {
          OR: [{ createdAt: { gt: cursor.createdAt } }, { createdAt: cursor.createdAt, userId: { gt: cursor.id } }],
        }),
      },
      include: { user: { select: { email: true, name: true } } },
      orderBy: [{ createdAt: "asc" }, { userId: "asc" }],
      take: page.limit + 1,
    });
    return toPage(
      rows,
      page.limit,
      (row) => ({ createdAt: row.createdAt, id: row.userId }),
      (row) => toMember(row),
    );
  }

  /** Adds an existing account: the person signs up first, then an owner or admin adds them by email. */
  async addMember(actor: WorkspaceMembership, request: AddMemberRequest): Promise<WorkspaceMember> {
    if (!canAddMember(actor.role, request.role)) {
      throw insufficientRole(
        actor.role === "ADMIN"
          ? "Admins can only add members. Ask the owner to add admins."
          : "Only owners and admins can add people.",
      );
    }
    const user = await this.prisma.user.findUnique({ where: { email: request.email }, select: { id: true } });
    if (!user) {
      throw new UnprocessableEntityException({
        code: "USER_NOT_FOUND",
        message: "No DoStack account uses that email. Ask them to sign up first, then add them.",
      });
    }
    try {
      const row = await this.prisma.workspaceMember.create({
        data: { workspaceId: actor.workspaceId, userId: user.id, role: request.role },
        include: { user: { select: { email: true, name: true } } },
      });
      await this.audit.record({
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        action: "member.added",
        targetType: "member",
        targetId: user.id,
        metadata: { email: request.email, role: request.role },
      });
      return toMember(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException({ code: "ALREADY_MEMBER", message: "That person is already a member." });
      }
      throw error;
    }
  }

  async updateMember(
    actor: WorkspaceMembership,
    userId: string,
    request: UpdateMemberRequest,
  ): Promise<WorkspaceMember> {
    const target = await this.findMember(actor.workspaceId, userId);
    if (!canChangeRole(actor.role, target.role)) {
      throw insufficientRole(
        target.role === "OWNER" ? "The owner's role cannot be changed." : "Only the workspace owner can change roles.",
      );
    }
    const row = await this.prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: actor.workspaceId, userId } },
      data: { role: request.role },
      include: { user: { select: { email: true, name: true } } },
    });
    await this.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      action: "member.role_changed",
      targetType: "member",
      targetId: userId,
      metadata: { from: target.role, to: request.role },
    });
    return toMember(row);
  }

  async removeMember(actor: WorkspaceMembership, userId: string): Promise<void> {
    const target = await this.findMember(actor.workspaceId, userId);
    if (!canRemoveMember(actor, { userId, role: target.role })) {
      throw insufficientRole(
        target.role === "OWNER"
          ? "The workspace owner cannot be removed."
          : "You don't have permission to remove this member.",
      );
    }
    await this.prisma.$transaction([
      this.prisma.workspaceMember.delete({
        where: { workspaceId_userId: { workspaceId: actor.workspaceId, userId } },
      }),
      // What agents remembered about this person here leaves with them (ADR 0010).
      this.prisma.agentMemory.deleteMany({ where: { workspaceId: actor.workspaceId, userId } }),
    ]);
    await this.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      action: actor.userId === userId ? "member.left" : "member.removed",
      targetType: "member",
      targetId: userId,
    });
  }

  private async findMember(workspaceId: string, userId: string): Promise<{ role: WorkspaceRole }> {
    const member = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { role: true },
    });
    if (!member) throw new NotFoundException({ code: "MEMBER_NOT_FOUND", message: "Member not found." });
    return member;
  }
}

function toWorkspace(
  row: { id: string; name: string; slug: string; autoApproveScripts: boolean; createdAt: Date },
  role: WorkspaceRole,
): Workspace {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    role,
    autoApproveScripts: row.autoApproveScripts,
    createdAt: row.createdAt.toISOString(),
  };
}

function toMember(row: {
  userId: string;
  role: WorkspaceRole;
  createdAt: Date;
  user: { email: string; name: string };
}): WorkspaceMember {
  return {
    userId: row.userId,
    email: row.user.email,
    displayName: row.user.name,
    role: row.role,
    joinedAt: row.createdAt.toISOString(),
  };
}
