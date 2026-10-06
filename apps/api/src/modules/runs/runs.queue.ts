import { Inject, Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { RUNS_QUEUE } from "@agentos/contracts";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { API_CONFIG } from "../../config/config.module";
import { type ApiEnv } from "../../config/env.schema";

/**
 * Producer side of the runs queue. Jobs carry only the run id; the worker
 * loads everything else from the database, so a job is safe to repeat.
 */
@Injectable()
export class RunsQueue implements OnModuleDestroy {
  private readonly logger = new Logger(RunsQueue.name);
  private readonly connection: Redis;
  private readonly queue: Queue;

  constructor(@Inject(API_CONFIG) config: ApiEnv) {
    // BullMQ requires maxRetriesPerRequest: null on its connections.
    this.connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: true });
    this.connection.on("error", () => undefined);
    // Tests use their own key prefix so they never feed jobs to a development worker.
    this.queue = new Queue(RUNS_QUEUE, {
      connection: this.connection,
      prefix: config.NODE_ENV === "test" ? "agentos-test" : "bull",
    });
  }

  /**
   * Enqueues (or re-enqueues) a run. Returns false instead of throwing when
   * Redis is unavailable: the worker's sweeper picks up queued runs later.
   */
  async enqueue(runId: string): Promise<boolean> {
    try {
      await this.queue.add(
        "run",
        { runId },
        // Unique per enqueue so a resume is never swallowed by a finished job;
        // the worker's per-run lock prevents two executions at once.
        {
          jobId: `${runId}-${Date.now()}`,
          removeOnComplete: true,
          removeOnFail: 100,
          attempts: 3,
          backoff: { type: "exponential", delay: 2_000 },
        },
      );
      return true;
    } catch {
      this.logger.warn({ runId }, "Could not enqueue run; the worker sweeper will retry");
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close().catch(() => undefined);
    await this.connection.quit().catch(() => this.connection.disconnect());
  }
}
