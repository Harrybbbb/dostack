import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import { Redis } from "ioredis";
import { API_CONFIG } from "../../config/config.module";
import { type ApiEnv } from "../../config/env.schema";

@Injectable()
export class RedisService implements OnModuleDestroy {
  readonly client: Redis;

  constructor(@Inject(API_CONFIG) config: ApiEnv) {
    this.client = new Redis(config.REDIS_URL, {
      lazyConnect: true,
      // Fail fast on health checks instead of queueing commands forever.
      maxRetriesPerRequest: 1,
      enableOfflineQueue: true,
      connectTimeout: 2_000,
    });
    // ioredis emits connection errors as events; without a listener they are
    // re-thrown as unhandled. Health checks surface the failure instead.
    this.client.on("error", () => undefined);
  }

  async ping(): Promise<void> {
    if (this.client.status === "wait" || this.client.status === "end") await this.client.connect();
    await this.client.ping();
  }

  /** Iterates keys with SCAN (never KEYS) so large keyspaces do not block Redis. */
  async countKeys(pattern: string): Promise<number> {
    let cursor = "0";
    let count = 0;
    do {
      const [next, keys] = await this.client.scan(cursor, "MATCH", pattern, "COUNT", 100);
      cursor = next;
      count += keys.length;
    } while (cursor !== "0");
    return count;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client.status !== "end" && this.client.status !== "wait") await this.client.quit();
  }
}
