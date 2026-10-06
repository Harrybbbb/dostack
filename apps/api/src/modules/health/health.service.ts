import { Injectable } from "@nestjs/common";
import {
  type DependencyCheck,
  type HealthResponse,
  type HealthStatus,
  WORKER_HEARTBEAT_KEY_PREFIX,
  type WorkersCheck,
} from "@agentos/contracts";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { RedisService } from "../../infrastructure/redis/redis.service";
import { APP_VERSION } from "../../version";

export const HEALTH_CHECK_TIMEOUT_MS = 2_000;

async function timed(check: () => Promise<void>, timeoutMs: number): Promise<DependencyCheck> {
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
      }),
    ]);
    return { status: "up", latencyMs: Math.round(performance.now() - started) };
  } catch (error) {
    // Only a coarse reason is exposed; driver messages can include hostnames or credentials.
    const reason = error instanceof Error && error.message === "timed out" ? "timed out" : "unreachable";
    return { status: "down", latencyMs: Math.round(performance.now() - started), error: reason };
  } finally {
    clearTimeout(timer);
  }
}

export function overallStatus(database: DependencyCheck, redis: DependencyCheck, workers: WorkersCheck): HealthStatus {
  if (database.status === "down" || redis.status === "down") return "down";
  if (workers.status === "down") return "degraded";
  return "ok";
}

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async check(): Promise<HealthResponse> {
    const [database, redis] = await Promise.all([
      timed(() => this.prisma.ping(), HEALTH_CHECK_TIMEOUT_MS),
      timed(() => this.redis.ping(), HEALTH_CHECK_TIMEOUT_MS),
    ]);
    const workers = await this.checkWorkers(redis);

    return {
      status: overallStatus(database, redis, workers),
      version: APP_VERSION,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      checks: { database, redis, workers },
    };
  }

  private async checkWorkers(redis: DependencyCheck): Promise<WorkersCheck> {
    if (redis.status === "down") return { status: "down", count: 0 };
    try {
      const count = await this.redis.countKeys(`${WORKER_HEARTBEAT_KEY_PREFIX}*`);
      return { status: count > 0 ? "up" : "down", count };
    } catch {
      return { status: "down", count: 0 };
    }
  }
}
