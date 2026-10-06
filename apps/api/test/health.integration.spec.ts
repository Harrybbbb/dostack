import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { healthResponseSchema, workerHeartbeatKey } from "@agentos/contracts";
import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";
import { loadDotEnv } from "../src/config/load-env";
import { testDatabaseUrl } from "./support/test-database";

/**
 * Runs against real PostgreSQL and Redis (docker compose / CI services).
 * Enabled with AGENTOS_INTEGRATION=1; skipped otherwise.
 */
const enabled = process.env.AGENTOS_INTEGRATION === "1";

describe.runIf(enabled)("health against real infrastructure", () => {
  let app: INestApplication;
  let redis: Redis;
  const workerId = `integration-test-${process.pid}`;

  beforeAll(async () => {
    loadDotEnv();
    process.env.DATABASE_URL = testDatabaseUrl();
    process.env.LOG_LEVEL = "silent";
    process.env.NODE_ENV = "test";
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app, { WEB_BASE_URL: "http://localhost:3000", TRUSTED_PROXIES: ["loopback"] });
    await app.init();
    redis = new Redis(process.env.REDIS_URL!);
  });

  afterAll(async () => {
    await redis?.del(workerHeartbeatKey(workerId));
    await redis?.quit();
    await app?.close();
  });

  it("reports database and redis up", async () => {
    const res = await request(app.getHttpServer()).get("/v1/health");
    const body = healthResponseSchema.parse(res.body);
    expect(body.checks.database.status).toBe("up");
    expect(body.checks.redis.status).toBe("up");
  });

  it("counts a live worker heartbeat", async () => {
    await redis.set(workerHeartbeatKey(workerId), "{}", "EX", 30);
    const res = await request(app.getHttpServer()).get("/v1/health").expect(200);
    expect(healthResponseSchema.parse(res.body).checks.workers.count).toBeGreaterThanOrEqual(1);
  });
});
