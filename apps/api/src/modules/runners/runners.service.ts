import { randomBytes } from "node:crypto";
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import {
  RUNNER_ONLINE_MS,
  RUNNER_TOKEN_PREFIX,
  type RegisterRunnerRequest,
  type Runner,
  type RunnerAction,
  type RunnerHeartbeat,
  type RunnerProgress,
  type RunnerResult,
  runnerCapabilitySchema,
} from "@agentos/contracts";
import { appendRunEvent, type Prisma } from "@agentos/db";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { AuditService } from "../audit/audit.service";
import { RunStreamService } from "../runs/run-stream.service";
import { type WorkspaceMembership } from "../workspaces/workspace-access.guard";
import { hashRunnerToken, type RunnerIdentity } from "./runner-auth.guard";

const include = { createdBy: { select: { id: true, name: true } } } as const;
type Row = Prisma.RunnerGetPayload<{ include: typeof include }>;

const CLAIM_WAIT_MS = 25_000;
const CLAIM_POLL_MS = 1_000;

function actionNotFound(): NotFoundException {
  return new NotFoundException({ code: "ACTION_NOT_FOUND", message: "Action not found." });
}

const canRevoke = (actor: Pick<WorkspaceMembership, "userId" | "role">, row: { createdById: string | null }) =>
  actor.role !== "MEMBER" || row.createdById === actor.userId;

@Injectable()
export class RunnersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly stream: RunStreamService,
  ) {}

  private toRunner(row: Row, actor: Pick<WorkspaceMembership, "userId" | "role">): Runner {
    return {
      id: row.id,
      name: row.name,
      capabilities: row.capabilities,
      platform: row.platform,
      version: row.version,
      online: !row.revokedAt && !!row.lastSeenAt && Date.now() - row.lastSeenAt.getTime() < RUNNER_ONLINE_MS,
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
      createdBy: row.createdBy ? { id: row.createdBy.id, displayName: row.createdBy.name } : null,
      canRevoke: canRevoke(actor, row),
      createdAt: row.createdAt.toISOString(),
    };
  }

  async list(membership: WorkspaceMembership): Promise<{ items: Runner[] }> {
    const rows = await this.prisma.runner.findMany({
      where: { workspaceId: membership.workspaceId, revokedAt: null },
      include,
      orderBy: { createdAt: "asc" },
    });
    return { items: rows.map((row) => this.toRunner(row, membership)) };
  }

  /** Any member can register a runner for their own machine. The token is returned once. */
  async register(
    membership: WorkspaceMembership,
    request: RegisterRunnerRequest,
  ): Promise<{ runner: Runner; token: string }> {
    const token = `${RUNNER_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const row = await this.prisma.runner.create({
      data: {
        workspaceId: membership.workspaceId,
        name: request.name,
        tokenHash: hashRunnerToken(token),
        createdById: membership.userId,
        capabilities: [],
      },
      include,
    });
    await this.audit.record({
      workspaceId: membership.workspaceId,
      actorId: membership.userId,
      action: "runner.registered",
      targetType: "runner",
      targetId: row.id,
      metadata: { name: row.name },
    });
    return { runner: this.toRunner(row, membership), token };
  }

  async revoke(membership: WorkspaceMembership, runnerId: string): Promise<void> {
    const row = await this.prisma.runner.findFirst({
      where: { id: runnerId, workspaceId: membership.workspaceId, revokedAt: null },
    });
    if (!row) throw new NotFoundException({ code: "RUNNER_NOT_FOUND", message: "Runner not found." });
    if (!canRevoke(membership, row)) {
      throw new ForbiddenException({
        code: "INSUFFICIENT_ROLE",
        message: "Only whoever registered this runner and workspace admins or owners can revoke it.",
      });
    }
    await this.prisma.$transaction([
      this.prisma.runner.update({ where: { id: row.id }, data: { revokedAt: new Date() } }),
      // Work it had claimed goes back to the queue for another runner (or fails on timeout).
      this.prisma.runnerAction.updateMany({
        where: { runnerId: row.id, status: "CLAIMED" },
        data: { status: "PENDING", runnerId: null, claimedAt: null },
      }),
    ]);
    await this.audit.record({
      workspaceId: membership.workspaceId,
      actorId: membership.userId,
      action: "runner.revoked",
      targetType: "runner",
      targetId: row.id,
      metadata: { name: row.name },
    });
  }

  async heartbeat(runner: RunnerIdentity, body: RunnerHeartbeat): Promise<{ ok: true }> {
    await this.prisma.runner.update({
      where: { id: runner.id },
      data: { capabilities: body.capabilities, platform: body.platform, version: body.version, lastSeenAt: new Date() },
    });
    return { ok: true };
  }

  /**
   * Long-poll: waits up to 25s for an action this runner can perform and
   * claims it atomically (SKIP LOCKED), so two runners never get the same action.
   */
  async claim(runner: RunnerIdentity, closed: () => boolean): Promise<RunnerAction | null> {
    const deadline = Date.now() + CLAIM_WAIT_MS;
    while (!closed()) {
      const self = await this.prisma.runner.update({
        where: { id: runner.id },
        data: { lastSeenAt: new Date() },
        select: { capabilities: true, revokedAt: true },
      });
      if (self.revokedAt) return null;
      if (self.capabilities.length > 0) {
        const [row] = await this.prisma.$queryRaw<
          { id: string; runId: string; capability: string; tool: string; args: unknown }[]
        >`
          UPDATE "runner_actions" SET "status" = 'CLAIMED', "runnerId" = ${runner.id}::uuid, "claimedAt" = now()
          WHERE "id" = (
            SELECT "id" FROM "runner_actions"
            WHERE "workspaceId" = ${runner.workspaceId}::uuid AND "status" = 'PENDING'
              AND "capability" = ANY(${self.capabilities}::text[])
            ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED
          )
          RETURNING "id", "runId", "capability", "tool", "args"`;
        if (row) {
          const capability = runnerCapabilitySchema.parse(row.capability);
          return {
            id: row.id,
            runId: row.runId,
            capability,
            tool: row.tool,
            args: row.args as Record<string, unknown>,
          };
        }
      }
      if (Date.now() >= deadline) return null;
      await new Promise((resolve) => setTimeout(resolve, CLAIM_POLL_MS));
    }
    return null;
  }

  /** Streams Claude Code progress from the runner into the run's event log. */
  async progress(runner: RunnerIdentity, actionId: string, body: RunnerProgress): Promise<{ ok: true }> {
    const action = await this.claimedAction(runner, actionId);
    let sequence = 0;
    for (const line of body.lines) {
      const event = await appendRunEvent(this.prisma, {
        runId: action.runId,
        workspaceId: action.workspaceId,
        taskId: action.taskId,
        type: "claude_code.output",
        payload: { kind: line.kind, text: line.text, runner: runner.name },
      });
      sequence = event.sequence;
    }
    await this.stream.notify(action.runId, sequence);
    return { ok: true };
  }

  async result(runner: RunnerIdentity, actionId: string, body: RunnerResult): Promise<{ ok: true }> {
    const action = await this.claimedAction(runner, actionId);
    await this.prisma.runnerAction.update({
      where: { id: action.id },
      data: {
        status: body.ok ? "SUCCEEDED" : "FAILED",
        output: body.output ?? null,
        error: body.ok ? null : (body.error ?? "The runner reported a failure."),
        finishedAt: new Date(),
      },
    });
    return { ok: true };
  }

  private async claimedAction(runner: RunnerIdentity, actionId: string) {
    const action = await this.prisma.runnerAction.findFirst({
      where: { id: actionId, workspaceId: runner.workspaceId, runnerId: runner.id },
    });
    if (!action) throw actionNotFound();
    if (action.status !== "CLAIMED") {
      throw new ConflictException({
        code: "ACTION_FINISHED",
        message: "This action is no longer assigned to this runner.",
      });
    }
    return action;
  }
}
