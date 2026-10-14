import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  canTransitionRun,
  type CreateRunRequest,
  isTerminalRunStatus,
  type Page,
  type Run,
  type RunEvent,
  type RunEventsQuery,
  type RunListQuery,
  type RunMessage,
  type SendRunMessageRequest,
  type Task,
} from "@agentos/contracts";
import { appendRunEvent, lockRun, Prisma } from "@agentos/db";
import { decodeCursor, toPage } from "../../common/pagination";
import { API_CONFIG } from "../../config/config.module";
import { type ApiEnv } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { RedisRateLimiter } from "../../infrastructure/redis/rate-limiter";
import { RedisService } from "../../infrastructure/redis/redis.service";
import { AuditService } from "../audit/audit.service";
import { agentNotFound } from "../agents/agents.service";
import { type WorkspaceMembership } from "../workspaces/workspace-access.guard";
import { canManageRun } from "./run-policy";
import { RunStreamService } from "./run-stream.service";
import { RunsQueue } from "./runs.queue";
import { publicText, toPublicEvent } from "./public-events";

const runInclude = {
  agent: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  _count: { select: { approvals: { where: { status: "PENDING" } } } },
} as const;
type RunRow = Prisma.RunGetPayload<{ include: typeof runInclude }>;

const ACTIVE_STATUSES = ["QUEUED", "PLANNING", "RUNNING", "WAITING_FOR_APPROVAL", "CANCEL_REQUESTED"] as const;

function runFinished(): ConflictException {
  return new ConflictException({ code: "RUN_FINISHED", message: "This run has already finished. Start a new one." });
}

export function runNotFound(): NotFoundException {
  return new NotFoundException({ code: "RUN_NOT_FOUND", message: "Run not found." });
}

@Injectable()
export class RunsService {
  private readonly limiter: RedisRateLimiter;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: RunsQueue,
    private readonly stream: RunStreamService,
    private readonly audit: AuditService,
    redis: RedisService,
    @Inject(API_CONFIG) private readonly env: ApiEnv,
  ) {
    this.limiter = new RedisRateLimiter(
      redis.client,
      env.NODE_ENV === "test" ? `agentos:rate:test-${process.pid}-${Date.now()}:` : "agentos:rate:",
    );
  }

  /**
   * A run for a request that names no agent (ADR 0016). It starts with the person's most recent agent (or
   * the workspace's latest one); with more than one agent to choose from, the worker lets jev pick the best
   * fit in its routing request before planning, and keeps this one when jev isn't sure.
   */
  async createUnaddressed(
    membership: WorkspaceMembership,
    request: CreateRunRequest,
  ): Promise<{ run: Run; created: boolean }> {
    const active = { workspaceId: membership.workspaceId, status: "ACTIVE" as const };
    const agents = await this.prisma.agent.findMany({
      where: active,
      select: { id: true },
      orderBy: { updatedAt: "desc" },
      take: 2,
    });
    if (agents.length === 0) {
      throw new ConflictException({ code: "NO_AGENTS", message: "Create an agent first, then ask it to do things." });
    }
    const recent = await this.prisma.run.findFirst({
      where: { workspaceId: membership.workspaceId, createdById: membership.userId, agent: { status: "ACTIVE" } },
      orderBy: { createdAt: "desc" },
      select: { agentId: true },
    });
    return this.create(membership, recent?.agentId ?? agents[0]!.id, request, { pickAgent: agents.length > 1 });
  }

  /**
   * Creates a run for an active agent and queues it. Idempotent per
   * workspace and key: a repeat returns the original run (`created: false`).
   */
  async create(
    membership: WorkspaceMembership,
    agentId: string,
    request: CreateRunRequest,
    options: { pickAgent?: boolean } = {},
  ): Promise<{ run: Run; created: boolean }> {
    const agent = await this.prisma.agent.findFirst({
      where: { id: agentId, workspaceId: membership.workspaceId },
      select: { id: true, status: true, currentVersion: true },
    });
    if (!agent) throw agentNotFound();
    if (agent.status === "ARCHIVED") {
      throw new ConflictException({ code: "AGENT_ARCHIVED", message: "Restore this agent before running it." });
    }

    if (request.idempotencyKey) {
      const existing = await this.findByKey(membership.workspaceId, request.idempotencyKey);
      if (existing) return { run: toRun(existing), created: false };
    }
    if (request.followUpOf) {
      // Only a run of this workspace; anything else looks exactly like a run that doesn't exist.
      const previous = await this.prisma.run.findFirst({
        where: { id: request.followUpOf, workspaceId: membership.workspaceId },
        select: { id: true },
      });
      if (!previous) throw runNotFound();
    }
    const limit = await this.limiter.consume(`runs:${membership.userId}`, {
      window: 60,
      max: this.env.RUN_CREATE_LIMIT_PER_MINUTE,
    });
    if (!limit.allowed) {
      throw new HttpException(
        { code: "RATE_LIMITED", message: `You're starting runs too quickly. Try again in ${limit.retryAfter}s.` },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    let row: RunRow;
    let sequence: number;
    try {
      ({ row, sequence } = await this.prisma.$transaction(async (tx) => {
        const created = await tx.run.create({
          data: {
            workspaceId: membership.workspaceId,
            agentId: agent.id,
            agentVersion: agent.currentVersion,
            objective: request.objective,
            idempotencyKey: request.idempotencyKey ?? null,
            createdById: membership.userId,
            inputSource: request.source ?? "TYPED",
            previousRunId: request.followUpOf ?? null,
            pickAgent: options.pickAgent ?? false,
          },
        });
        const event = await appendRunEvent(tx, {
          runId: created.id,
          workspaceId: membership.workspaceId,
          type: "run.created",
          payload: {
            objective: request.objective,
            agentVersion: agent.currentVersion,
            // Internal only (the public projection keeps none of this payload): for latency reports.
            ...(request.timing && { timing: request.timing }),
          },
        });
        const full = await tx.run.findUniqueOrThrow({ where: { id: created.id }, include: runInclude });
        return { row: full, sequence: event.sequence };
      }));
    } catch (error) {
      // Two concurrent creates with the same key: the loser returns the winner's run.
      if (request.idempotencyKey && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await this.findByKey(membership.workspaceId, request.idempotencyKey);
        if (existing) return { run: toRun(existing), created: false };
      }
      throw error;
    }

    await this.stream.notify(row.id, sequence);
    await this.queue.enqueue(row.id);
    await this.audit.record({
      workspaceId: membership.workspaceId,
      actorId: membership.userId,
      action: "run.created",
      targetType: "run",
      targetId: row.id,
      metadata: { agentId: agent.id, agentVersion: agent.currentVersion },
    });
    return { run: toRun(row), created: true };
  }

  async list(membership: WorkspaceMembership, query: RunListQuery): Promise<Page<Run>> {
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    const status =
      query.status === "ALL" ? undefined : query.status === "ACTIVE" ? { in: [...ACTIVE_STATUSES] } : query.status;
    const rows = await this.prisma.run.findMany({
      where: {
        workspaceId: membership.workspaceId,
        ...(status && { status }),
        ...(query.agentId && { agentId: query.agentId }),
        ...(cursor && {
          OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }],
        }),
      },
      include: runInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
    });
    return toPage(rows, query.limit, (row) => ({ createdAt: row.createdAt, id: row.id }), toRun);
  }

  async get(membership: WorkspaceMembership, runId: string): Promise<Run> {
    return toRun(await this.find(membership, runId));
  }

  async tasks(membership: WorkspaceMembership, runId: string): Promise<{ items: Task[] }> {
    const run = await this.find(membership, runId);
    const rows = await this.prisma.task.findMany({ where: { runId: run.id }, orderBy: { position: "asc" } });
    return {
      items: rows.map((task) => ({
        id: task.id,
        key: task.key,
        title: task.title,
        objective: task.objective,
        status: task.status,
        dependsOn: task.dependsOn,
        attempt: task.attempt,
        output: publicText(task.output),
        error: publicText(task.error),
        startedAt: task.startedAt?.toISOString() ?? null,
        finishedAt: task.finishedAt?.toISOString() ?? null,
      })),
    };
  }

  async events(
    membership: WorkspaceMembership,
    runId: string,
    query: RunEventsQuery,
  ): Promise<{ items: RunEvent[]; lastSequence: number }> {
    const run = await this.find(membership, runId);
    const { items, lastSequence } = await this.eventsAfter(run.id, query.afterSequence, query.limit);
    return { items, lastSequence };
  }

  /**
   * Public events with sequence > `after`, oldest first (see `toPublicEvent`). Used by the events endpoint
   * and the SSE stream. `lastSequence` and `scanned` count the underlying rows, so a cursor still moves past
   * internal-only events that were filtered out.
   */
  async eventsAfter(
    runId: string,
    after: number,
    limit: number,
  ): Promise<{ items: RunEvent[]; lastSequence: number; scanned: number }> {
    const rows = await this.prisma.runEvent.findMany({
      where: { runId, sequence: { gt: after } },
      orderBy: { sequence: "asc" },
      take: limit,
    });
    const items = rows.map(toPublicEvent).filter((event): event is RunEvent => event !== null);
    return { items, lastSequence: rows.at(-1)?.sequence ?? after, scanned: rows.length };
  }

  /** Workspace-scoped lookup used by the SSE stream before it starts. */
  async findForStream(membership: WorkspaceMembership, runId: string): Promise<{ id: string; status: Run["status"] }> {
    const run = await this.find(membership, runId);
    return { id: run.id, status: run.status };
  }

  async status(runId: string): Promise<Run["status"] | undefined> {
    return (await this.prisma.run.findUnique({ where: { id: runId }, select: { status: true } }))?.status;
  }

  /**
   * Cancels a run. Runs that aren't executing (queued, waiting for approval)
   * stop immediately; executing runs get CANCEL_REQUESTED and the worker stops
   * them at its next step.
   */
  async cancel(membership: WorkspaceMembership, runId: string): Promise<Run> {
    const run = await this.find(membership, runId);
    if (!canManageRun(membership, run.createdById)) {
      throw new ForbiddenException({
        code: "INSUFFICIENT_ROLE",
        message: "Only the person who started this run and workspace admins or owners can cancel it.",
      });
    }
    if (isTerminalRunStatus(run.status)) {
      throw new ConflictException({ code: "RUN_FINISHED", message: "This run has already finished." });
    }
    if (run.status === "CANCEL_REQUESTED") return toRun(run);

    const immediate = run.status === "QUEUED" || run.status === "WAITING_FOR_APPROVAL";
    const next = immediate ? "CANCELLED" : "CANCEL_REQUESTED";
    const sequence = await this.prisma.$transaction(async (tx) => {
      await lockRun(tx, run.id);
      const { count } = await tx.run.updateMany({
        where: { id: run.id, status: run.status },
        data: { status: next, ...(immediate && { finishedAt: new Date(), summary: "Cancelled before finishing." }) },
      });
      if (count === 0) throw new ConflictException({ code: "RUN_CHANGED", message: "The run changed. Try again." });
      if (immediate) {
        await tx.approvalRequest.updateMany({
          where: { runId: run.id, status: "PENDING" },
          data: { status: "CANCELLED", resolvedAt: new Date() },
        });
        await tx.task.updateMany({
          where: { runId: run.id, status: { in: ["PENDING", "READY", "RUNNING", "WAITING_FOR_APPROVAL"] } },
          data: { status: "CANCELLED", finishedAt: new Date() },
        });
      }
      const event = await appendRunEvent(tx, {
        runId: run.id,
        workspaceId: run.workspaceId,
        type: "run.status",
        payload: { from: run.status, to: next, reason: "Cancelled by a person." },
      });
      return event.sequence;
    });
    await this.stream.notify(run.id, sequence);
    if (!immediate) await this.stream.control(run.id, "cancel");
    await this.audit.record({
      workspaceId: run.workspaceId,
      actorId: membership.userId,
      action: "run.cancelled",
      targetType: "run",
      targetId: run.id,
    });
    return this.get(membership, run.id);
  }

  /**
   * Interrupts a run with something new to do (ADR 0010). The worker cuts its current model turn short
   * and hands the message to every running step; a run never finishes with a message unread. Anything
   * waiting for approval is cancelled, since the person changed course (the agent asks again if it
   * still needs to), and a run parked on approvals resumes.
   *
   * With `continue` (the Mac app's voice notch, ADR 0017), a run that succeeded or failed picks up again
   * instead of answering 409: it's queued once more and the worker handles the message as a follow-up step
   * that sees the earlier results. Cancelled and timed-out runs stay finished.
   */
  async sendMessage(
    membership: WorkspaceMembership,
    runId: string,
    request: SendRunMessageRequest,
  ): Promise<{ message: RunMessage; run: Run }> {
    const run = await this.find(membership, runId);
    if (!canManageRun(membership, run.createdById)) {
      throw new ForbiddenException({
        code: "INSUFFICIENT_ROLE",
        message: "Only the person who started this run and workspace admins or owners can interrupt it.",
      });
    }
    const limit = await this.limiter.consume(`run-messages:${membership.userId}`, { window: 60, max: 60 });
    if (!limit.allowed) {
      throw new HttpException(
        { code: "RATE_LIMITED", message: `You're sending messages too quickly. Try again in ${limit.retryAfter}s.` },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const { message, sequence, resumed, continued } = await this.prisma.$transaction(async (tx) => {
      await lockRun(tx, run.id);
      const current = await tx.run.findUniqueOrThrow({ where: { id: run.id }, select: { status: true } });
      const continuing = request.continue === true && canTransitionRun(current.status, "QUEUED");
      if (isTerminalRunStatus(current.status) && !continuing) throw runFinished();
      if (current.status === "CANCEL_REQUESTED") {
        throw new ConflictException({ code: "RUN_STOPPING", message: "This run is stopping. Start a new one." });
      }
      const created = await tx.runMessage.create({
        data: {
          workspaceId: run.workspaceId,
          runId: run.id,
          authorId: membership.userId,
          text: request.text,
          source: request.source,
        },
      });
      let last = await appendRunEvent(tx, {
        runId: run.id,
        workspaceId: run.workspaceId,
        type: "user.message",
        payload: { messageId: created.id, text: request.text, source: request.source, by: membership.userId },
      });
      const pending = await tx.approvalRequest.findMany({
        where: { runId: run.id, status: "PENDING" },
        select: { id: true, taskId: true },
      });
      if (pending.length > 0) {
        await tx.approvalRequest.updateMany({
          where: { id: { in: pending.map((a) => a.id) } },
          data: {
            status: "CANCELLED",
            resolvedAt: new Date(),
            resolvedById: membership.userId,
            note: "The person interrupted with new instructions; follow those instead.",
          },
        });
        for (const approval of pending) {
          last = await appendRunEvent(tx, {
            runId: run.id,
            workspaceId: run.workspaceId,
            taskId: approval.taskId,
            type: "approval.resolved",
            payload: { approvalId: approval.id, status: "CANCELLED", by: membership.userId },
          });
        }
      }
      let resume = false;
      if (continuing) {
        // Its earlier steps and results stay; the worker adds one for this message and finishes again.
        await tx.run.update({
          where: { id: run.id },
          data: { status: "QUEUED", finishedAt: null, summary: null, errorSummary: null },
        });
        last = await appendRunEvent(tx, {
          runId: run.id,
          workspaceId: run.workspaceId,
          type: "run.status",
          payload: { from: current.status, to: "QUEUED", reason: "Continued by a person." },
        });
        resume = true;
      } else if (current.status === "WAITING_FOR_APPROVAL") {
        await tx.run.update({ where: { id: run.id }, data: { status: "RUNNING" } });
        last = await appendRunEvent(tx, {
          runId: run.id,
          workspaceId: run.workspaceId,
          type: "run.status",
          payload: { from: current.status, to: "RUNNING", reason: "New instructions from a person." },
        });
        resume = true;
      }
      return { message: created, sequence: last.sequence, resumed: resume, continued: continuing };
    });

    await this.stream.notify(run.id, sequence);
    await this.stream.control(run.id, "message");
    if (resumed) await this.queue.enqueue(run.id);
    await this.audit.record({
      workspaceId: run.workspaceId,
      actorId: membership.userId,
      action: "run.interrupted",
      targetType: "run",
      targetId: run.id,
      metadata: { source: request.source, ...(continued && { continued: true }) },
    });
    return {
      message: {
        id: message.id,
        text: message.text,
        source: message.source,
        createdAt: message.createdAt.toISOString(),
      },
      run: await this.get(membership, run.id),
    };
  }

  private findByKey(workspaceId: string, idempotencyKey: string): Promise<RunRow | null> {
    return this.prisma.run.findUnique({
      where: { workspaceId_idempotencyKey: { workspaceId, idempotencyKey } },
      include: runInclude,
    });
  }

  private async find(membership: WorkspaceMembership, runId: string): Promise<RunRow> {
    const run = await this.prisma.run.findFirst({
      where: { id: runId, workspaceId: membership.workspaceId },
      include: runInclude,
    });
    if (!run) throw runNotFound();
    return run;
  }
}

export function toRun(row: RunRow): Run {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    agent: { id: row.agent.id, name: row.agent.name, version: row.agentVersion },
    objective: row.objective,
    status: row.status,
    summary: publicText(row.summary),
    errorSummary: publicText(row.errorSummary),
    pendingApprovals: row._count.approvals,
    createdBy: row.createdBy ? { id: row.createdBy.id, displayName: row.createdBy.name } : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}
