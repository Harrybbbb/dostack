import { type Queue } from "bullmq";
import { type Redis } from "ioredis";
import { type Logger } from "pino";
import { type PrismaService } from "../infrastructure/infrastructure.module";
import { isRunLocked } from "./run-lock";
import { type RunStore } from "./run-store";

const SWEEP_EVERY_MS = 30_000;
const STALE_AFTER_MS = 60_000;
const SWEEPER_LOCK = "agentos:runs-sweeper";
/** High-volume detail that retention may remove; the rest of a run's log is kept. */
export const VERBOSE_EVENT_TYPES = ["model.message", "tool.call", "tool.result", "claude_code.output", "log"] as const;

/**
 * Periodic recovery, run by one worker at a time:
 * - active runs nobody holds the lock for (worker crashed, job lost) are re-queued;
 * - runs waiting with no pending approvals are resumed;
 * - approvals pending longer than the TTL time the run out;
 * - unlocked runs past their deadline are re-queued so the engine times them out;
 * - verbose events of finished runs past the retention period are deleted
 *   (status, approval, and summary events are kept as the run's history);
 * - finished runs nobody has learned from yet (lost memory job) are queued for learning.
 */
export class Sweeper {
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: Redis,
    private readonly store: RunStore,
    private readonly queue: Queue,
    private readonly logger: Logger,
    private readonly options: { approvalTtlMs: number; eventRetentionMs: number },
    private readonly memoryQueue?: Pick<Queue, "add">,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    void this.sweep();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async sweep(): Promise<void> {
    try {
      if ((await this.redis.set(SWEEPER_LOCK, "1", "PX", SWEEP_EVERY_MS - 1_000, "NX")) !== "OK") return;
      const stale = new Date(Date.now() - STALE_AFTER_MS);
      const active = await this.prisma.run.findMany({
        where: { status: { in: ["QUEUED", "PLANNING", "RUNNING", "CANCEL_REQUESTED"] }, updatedAt: { lt: stale } },
        select: { id: true },
        take: 100,
      });
      for (const run of active) {
        if (!(await isRunLocked(this.redis, run.id))) await this.enqueue(run.id);
      }

      const waiting = await this.prisma.run.findMany({
        where: { status: "WAITING_FOR_APPROVAL" },
        select: {
          id: true,
          workspaceId: true,
          approvals: {
            where: { status: "PENDING" },
            select: { requestedAt: true },
            orderBy: { requestedAt: "asc" },
            take: 1,
          },
        },
        take: 100,
      });
      for (const run of waiting) {
        const oldest = run.approvals[0];
        if (!oldest) {
          if (await this.store.transition(run, "RUNNING", { reason: "Approvals decided." })) await this.enqueue(run.id);
        } else if (oldest.requestedAt.getTime() < Date.now() - this.options.approvalTtlMs) {
          await this.prisma.approvalRequest.updateMany({
            where: { runId: run.id, status: "PENDING" },
            data: { status: "CANCELLED", resolvedAt: new Date(), note: "Expired" },
          });
          await this.store.transition(run, "TIMED_OUT", {
            reason: "No one decided the pending approval in time.",
            data: { finishedAt: new Date(), errorSummary: "An approval expired before anyone decided it." },
          });
        }
      }
      await this.learnMissed();
      await this.prune();
    } catch (error) {
      this.logger.warn({ err: error }, "Run sweep failed");
    }
  }

  /** Only recent runs: a person's older history isn't worth a model call per run. */
  private async learnMissed(): Promise<void> {
    if (!this.memoryQueue) return;
    const missed = await this.prisma.run.findMany({
      where: {
        memoryProcessedAt: null,
        createdById: { not: null },
        finishedAt: { gte: new Date(Date.now() - 86_400_000), lt: new Date(Date.now() - STALE_AFTER_MS) },
      },
      select: { id: true },
      take: 50,
    });
    for (const run of missed) await enqueueLearning(this.memoryQueue, run.id);
  }

  private async prune(): Promise<void> {
    const cutoff = new Date(Date.now() - this.options.eventRetentionMs);
    await this.prisma.runEvent.deleteMany({
      where: {
        type: { in: [...VERBOSE_EVENT_TYPES] },
        createdAt: { lt: cutoff },
        run: { status: { in: ["SUCCEEDED", "FAILED", "CANCELLED", "TIMED_OUT"] } },
      },
    });
    await this.prisma.devEmail.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 7 * 86_400_000) } } });
  }

  private async enqueue(runId: string): Promise<void> {
    await this.queue.add(
      "run",
      { runId },
      { jobId: `${runId}-sweep-${Date.now()}`, removeOnComplete: true, removeOnFail: 100 },
    );
  }
}

/** One learning job per run: the job id dedupes, and a failed job is kept so it isn't retried forever. */
export function enqueueLearning(queue: Pick<Queue, "add">, runId: string): Promise<unknown> {
  return queue.add(
    "learn",
    { runId },
    {
      jobId: `memory-${runId}`,
      attempts: 3,
      backoff: { type: "exponential", delay: 10_000 },
      removeOnComplete: true,
      removeOnFail: 1_000,
    },
  );
}
