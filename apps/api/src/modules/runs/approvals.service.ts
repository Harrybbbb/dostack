import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { type Approval, type ApprovalListQuery, type Page, type ResolveApprovalRequest } from "@agentos/contracts";
import { appendRunEvent, lockRun, type Prisma } from "@agentos/db";
import { decodeCursor, toPage } from "../../common/pagination";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { AuditService } from "../audit/audit.service";
import { type WorkspaceMembership } from "../workspaces/workspace-access.guard";
import { canManageRun } from "./run-policy";
import { RunStreamService } from "./run-stream.service";
import { RunsQueue } from "./runs.queue";
import { publicApprovalDetails } from "./public-events";

const approvalInclude = {
  run: { select: { id: true, objective: true, status: true, createdById: true, agent: { select: { name: true } } } },
  resolvedBy: { select: { id: true, name: true } },
} as const;
type ApprovalRow = Prisma.ApprovalRequestGetPayload<{ include: typeof approvalInclude }>;

/** The worker's tool that pauses a run until its starter uploads a resume (ADR 0014). */
export const RESUME_ACTION = "request_resume";

function approvalNotFound(): NotFoundException {
  return new NotFoundException({ code: "APPROVAL_NOT_FOUND", message: "Approval not found." });
}

@Injectable()
export class ApprovalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: RunsQueue,
    private readonly stream: RunStreamService,
    private readonly audit: AuditService,
  ) {}

  async list(membership: WorkspaceMembership, query: ApprovalListQuery & { runId?: string }): Promise<Page<Approval>> {
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    const rows = await this.prisma.approvalRequest.findMany({
      where: {
        workspaceId: membership.workspaceId,
        ...(query.status !== "ALL" && { status: query.status }),
        ...(query.runId && { runId: query.runId }),
        ...(cursor && {
          OR: [{ requestedAt: { lt: cursor.createdAt } }, { requestedAt: cursor.createdAt, id: { lt: cursor.id } }],
        }),
      },
      include: approvalInclude,
      orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
    });
    return toPage(rows, query.limit, (row) => ({ createdAt: row.requestedAt, id: row.id }), toApproval);
  }

  approve(membership: WorkspaceMembership, approvalId: string, request: ResolveApprovalRequest): Promise<Approval> {
    return this.resolve(membership, approvalId, "APPROVED", request);
  }

  reject(membership: WorkspaceMembership, approvalId: string, request: ResolveApprovalRequest): Promise<Approval> {
    return this.resolve(membership, approvalId, "REJECTED", request);
  }

  /**
   * Records the decision. When the run has no other pending approvals it goes
   * back to RUNNING and is re-queued; the worker then performs (approved) or
   * skips (rejected) the action and tells the model what happened.
   */
  private async resolve(
    membership: WorkspaceMembership,
    approvalId: string,
    status: "APPROVED" | "REJECTED",
    request: ResolveApprovalRequest,
  ): Promise<Approval> {
    const approval = await this.prisma.approvalRequest.findFirst({
      where: { id: approvalId, workspaceId: membership.workspaceId },
      include: approvalInclude,
    });
    if (!approval) throw approvalNotFound();
    if (!canManageRun(membership, approval.run.createdById)) {
      throw new ForbiddenException({
        code: "INSUFFICIENT_ROLE",
        message: "Only the person who started this run and workspace admins or owners can decide its approvals.",
      });
    }
    if (approval.status !== "PENDING") {
      throw new ConflictException({ code: "APPROVAL_RESOLVED", message: "This approval has already been decided." });
    }
    if (status === "APPROVED" && approval.action === RESUME_ACTION && approval.run.createdById) {
      // The agent needs the resume of whoever started the run: approving without one would just fail it.
      const resume = await this.prisma.resume.count({ where: { userId: approval.run.createdById } });
      if (resume === 0) {
        throw new ConflictException({
          code: "RESUME_REQUIRED",
          message: "Upload a resume first: the run continues as soon as it's in.",
        });
      }
    }

    const { sequences, resumed } = await this.prisma.$transaction(async (tx) => {
      await lockRun(tx, approval.runId);
      const { count } = await tx.approvalRequest.updateMany({
        where: { id: approval.id, status: "PENDING" },
        data: { status, resolvedAt: new Date(), resolvedById: membership.userId, note: request.note ?? null },
      });
      if (count === 0) {
        throw new ConflictException({ code: "APPROVAL_RESOLVED", message: "This approval has already been decided." });
      }
      const written = [
        await appendRunEvent(tx, {
          runId: approval.runId,
          workspaceId: approval.workspaceId,
          taskId: approval.taskId,
          type: "approval.resolved",
          payload: { approvalId: approval.id, status, by: membership.userId },
        }),
      ];
      const remaining = await tx.approvalRequest.count({ where: { runId: approval.runId, status: "PENDING" } });
      let resume = false;
      if (remaining === 0) {
        const moved = await tx.run.updateMany({
          where: { id: approval.runId, status: "WAITING_FOR_APPROVAL" },
          data: { status: "RUNNING" },
        });
        if (moved.count > 0) {
          resume = true;
          written.push(
            await appendRunEvent(tx, {
              runId: approval.runId,
              workspaceId: approval.workspaceId,
              type: "run.status",
              payload: { from: "WAITING_FOR_APPROVAL", to: "RUNNING", reason: "Approvals decided." },
            }),
          );
        }
      }
      return { sequences: written.map((e) => e.sequence), resumed: resume };
    });

    await this.stream.notify(approval.runId, Math.max(...sequences));
    if (resumed) await this.queue.enqueue(approval.runId);
    await this.audit.record({
      workspaceId: approval.workspaceId,
      actorId: membership.userId,
      action: status === "APPROVED" ? "approval.approved" : "approval.rejected",
      targetType: "approval",
      targetId: approval.id,
      metadata: { runId: approval.runId, summary: approval.summary },
    });
    const updated = await this.prisma.approvalRequest.findUniqueOrThrow({
      where: { id: approval.id },
      include: approvalInclude,
    });
    return toApproval(updated);
  }
}

function toApproval(row: ApprovalRow): Approval {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    runId: row.runId,
    taskId: row.taskId,
    agentName: row.run.agent.name,
    runObjective: row.run.objective,
    summary: row.summary,
    details: publicApprovalDetails(row.details),
    kind: row.action === RESUME_ACTION ? "resume" : "action",
    status: row.status,
    requestedAt: row.requestedAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolvedBy: row.resolvedBy ? { id: row.resolvedBy.id, displayName: row.resolvedBy.name } : null,
    note: row.note,
  };
}
