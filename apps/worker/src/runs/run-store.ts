import { canTransitionRun, type RunStatus, runEventsChannel, type TaskStatus } from "@agentos/contracts";
import { addRunUsage, appendRunEvent, lockRun, type Prisma } from "@agentos/db";
import { type Redis } from "ioredis";
import { type PrismaService } from "../infrastructure/infrastructure.module";

export interface RunRef {
  id: string;
  workspaceId: string;
}

/**
 * Every write the engine makes to a run goes through here: status
 * transitions are validated against the shared rules and recorded with an
 * event in one transaction, and subscribers are woken up after commit.
 */
export class RunStore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: Pick<Redis, "publish">,
  ) {}

  async emit(run: RunRef, type: string, payload: Record<string, unknown> = {}, taskId?: string | null): Promise<void> {
    const event = await appendRunEvent(this.prisma, {
      runId: run.id,
      workspaceId: run.workspaceId,
      type,
      payload,
      taskId,
    });
    await this.notify(run.id, event.sequence);
  }

  /**
   * Moves a run to `to` if that is allowed from its current status. Returns
   * false (and writes nothing) when the run has moved on, e.g. it was
   * cancelled meanwhile. `extra` lets callers update other columns atomically.
   */
  async transition(
    run: RunRef,
    to: RunStatus,
    options: {
      reason?: string;
      data?: Prisma.RunUpdateInput;
      /** Runs inside the same transaction after the lock; return false to abort without changes. */
      guard?: (tx: Prisma.TransactionClient, from: RunStatus) => Promise<boolean>;
    } = {},
  ): Promise<boolean> {
    const result = await this.prisma.$transaction(async (tx) => {
      await lockRun(tx, run.id);
      const current = await tx.run.findUniqueOrThrow({ where: { id: run.id }, select: { status: true } });
      if (current.status === to || !canTransitionRun(current.status, to)) return null;
      if (options.guard && !(await options.guard(tx, current.status))) return null;
      await tx.run.update({ where: { id: run.id }, data: { ...options.data, status: to } });
      const event = await appendRunEvent(tx, {
        runId: run.id,
        workspaceId: run.workspaceId,
        type: "run.status",
        payload: { from: current.status, to, ...(options.reason && { reason: options.reason }) },
      });
      return event.sequence;
    });
    if (result === null) return false;
    await this.notify(run.id, result);
    return true;
  }

  /** Updates a task's status (plus any columns in `data`) and records a task.status event. */
  async setTaskStatus(
    run: RunRef,
    task: { id: string; key: string; status: TaskStatus },
    to: TaskStatus,
    data: Prisma.TaskUpdateInput = {},
    reason?: string,
  ): Promise<void> {
    const from = task.status;
    await this.prisma.task.update({ where: { id: task.id }, data: { ...data, status: to } });
    task.status = to;
    await this.emit(run, "task.status", { key: task.key, from, to, ...(reason && { reason }) }, task.id);
  }

  async status(runId: string): Promise<RunStatus> {
    return (await this.prisma.run.findUniqueOrThrow({ where: { id: runId }, select: { status: true } })).status;
  }

  /** Total OpenAI tokens (input + output) the run has used so far. */
  async openaiTokens(runId: string): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ total: number | null }[]>`
      SELECT (COALESCE(("usage" -> 'openai' ->> 'input')::int, 0) + COALESCE(("usage" -> 'openai' ->> 'output')::int, 0)) AS "total"
      FROM "runs" WHERE "id" = ${runId}::uuid`;
    return Number(row?.total ?? 0);
  }

  addUsage(runId: string, provider: "openai" | "typesafe", usage: { input: number; output: number }): Promise<void> {
    return addRunUsage(this.prisma, runId, provider, usage);
  }

  private async notify(runId: string, sequence: number): Promise<void> {
    await this.redis.publish(runEventsChannel(runId), String(sequence)).catch(() => undefined);
  }
}
