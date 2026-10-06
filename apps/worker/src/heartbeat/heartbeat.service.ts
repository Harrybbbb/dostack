import { hostname } from "node:os";
import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy, Optional } from "@nestjs/common";
import {
  WORKER_HEARTBEAT_INTERVAL_MS,
  WORKER_HEARTBEAT_TTL_SECONDS,
  type WorkerHeartbeat,
  workerHeartbeatKey,
} from "@agentos/contracts";
import { type Logger } from "pino";
import { WORKER_CONFIG } from "../config/config.module";
import { type WorkerEnv } from "../config/env.schema";
import { LOGGER } from "../telemetry/logger";
import { type RuntimeInfo, RUNTIME_INFO } from "../runs/runs.module";
import { APP_VERSION } from "../version";
import { REDIS, type HeartbeatRedis } from "./redis.provider";

/**
 * Publishes this worker's liveness to Redis with a TTL. If the process dies
 * without a clean shutdown, the key expires and the API stops counting it.
 */
@Injectable()
export class HeartbeatService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer: NodeJS.Timeout | undefined;
  private readonly startedAt = new Date().toISOString();
  private readonly key: string;

  constructor(
    @Inject(REDIS) private readonly redis: HeartbeatRedis,
    @Inject(WORKER_CONFIG) private readonly config: WorkerEnv,
    @Inject(LOGGER) private readonly logger: Logger,
    @Optional() @Inject(RUNTIME_INFO) private readonly runtime?: RuntimeInfo,
  ) {
    this.key = workerHeartbeatKey(config.WORKER_ID);
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.beat();
    this.timer = setInterval(() => void this.beat(), WORKER_HEARTBEAT_INTERVAL_MS);
    this.timer.unref();
    this.logger.info({ key: this.key }, "worker ready; heartbeat started");
  }

  async beat(): Promise<boolean> {
    const payload: WorkerHeartbeat = {
      workerId: this.config.WORKER_ID,
      hostname: hostname(),
      pid: process.pid,
      version: APP_VERSION,
      startedAt: this.startedAt,
      lastSeenAt: new Date().toISOString(),
      ...(this.runtime && { runtime: await this.runtime().catch(() => undefined) }),
    };
    try {
      await this.redis.set(this.key, JSON.stringify(payload), "EX", WORKER_HEARTBEAT_TTL_SECONDS);
      return true;
    } catch (error) {
      // Keep running: Redis may recover, and the TTL already reflects the outage.
      this.logger.warn({ err: error instanceof Error ? error.message : String(error) }, "heartbeat failed");
      return false;
    }
  }

  /**
   * Runs in Nest's onModuleDestroy phase, which always precedes
   * onApplicationShutdown, where the Redis connection is closed.
   */
  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    try {
      await this.redis.del(this.key);
    } catch {
      // The TTL removes the key anyway.
    }
    this.logger.info("worker stopping; heartbeat removed");
  }
}
