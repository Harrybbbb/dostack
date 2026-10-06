import { Test } from "@nestjs/testing";
import { workerHeartbeatKey } from "@agentos/contracts";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadDotEnv } from "../src/config/load-env";
import { WorkerModule } from "../src/worker.module";
import { workerTestDatabaseUrl } from "./support/database";

/** Boots the real worker module against Redis. Enabled with AGENTOS_INTEGRATION=1. */
describe.runIf(process.env.AGENTOS_INTEGRATION === "1")("worker lifecycle against real Redis", () => {
  let redis: Redis;
  const workerId = `integration-worker-${process.pid}`;

  beforeAll(() => {
    loadDotEnv();
    process.env.WORKER_ID = workerId;
    process.env.LOG_LEVEL = "silent";
    process.env.NODE_ENV = "test";
    // Never let the booted worker (and its sweeper) touch the development database.
    process.env.DATABASE_URL = workerTestDatabaseUrl();
    redis = new Redis(process.env.REDIS_URL!);
  });

  afterAll(async () => {
    await redis.quit();
  });

  it("registers a heartbeat on start and removes it on close", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    const app = await moduleRef.init();
    const ttl = await redis.ttl(workerHeartbeatKey(workerId));
    expect(ttl).toBeGreaterThan(0);

    await app.close();
    expect(await redis.exists(workerHeartbeatKey(workerId))).toBe(0);
  });
});
