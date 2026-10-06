import { workerHeartbeatKey, workerHeartbeatSchema, WORKER_HEARTBEAT_TTL_SECONDS } from "@agentos/contracts";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { parseWorkerEnv, type WorkerEnv } from "../config/env.schema";
import { HeartbeatService } from "./heartbeat.service";
import { type HeartbeatRedis } from "./redis.provider";

class FakeRedis {
  store = new Map<string, { value: string; ttl: number }>();
  failSet = false;

  async set(key: string, value: string, _mode: "EX", ttl: number) {
    if (this.failSet) throw new Error("connection lost");
    this.store.set(key, { value, ttl });
    return "OK";
  }

  async del(key: string) {
    return this.store.delete(key) ? 1 : 0;
  }
}

const config: WorkerEnv = parseWorkerEnv({
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  REDIS_URL: "redis://x",
  DATABASE_URL: "postgresql://x/y",
  WORKER_ID: "w-1",
});
const logger = pino({ level: "silent" });

function make() {
  const redis = new FakeRedis();
  const service = new HeartbeatService(redis as unknown as HeartbeatRedis, config, logger);
  return { redis, service };
}

describe("HeartbeatService", () => {
  it("writes a schema-valid heartbeat with a TTL on bootstrap", async () => {
    const { redis, service } = make();
    await service.onApplicationBootstrap();
    const entry = redis.store.get(workerHeartbeatKey("w-1"));
    expect(entry?.ttl).toBe(WORKER_HEARTBEAT_TTL_SECONDS);
    const beat = workerHeartbeatSchema.parse(JSON.parse(entry!.value));
    expect(beat).toMatchObject({ workerId: "w-1", pid: process.pid });
    await service.onModuleDestroy();
  });

  it("removes the heartbeat on shutdown", async () => {
    const { redis, service } = make();
    await service.onApplicationBootstrap();
    await service.onModuleDestroy();
    expect(redis.store.size).toBe(0);
  });

  it("survives a Redis failure and recovers on the next beat", async () => {
    const { redis, service } = make();
    redis.failSet = true;
    expect(await service.beat()).toBe(false);
    redis.failSet = false;
    expect(await service.beat()).toBe(true);
    expect(redis.store.has(workerHeartbeatKey("w-1"))).toBe(true);
  });
});
