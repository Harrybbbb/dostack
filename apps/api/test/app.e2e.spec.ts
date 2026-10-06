import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { healthResponseSchema, apiErrorSchema } from "@agentos/contracts";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/bootstrap";
import { PrismaService } from "../src/infrastructure/database/prisma.service";
import { RedisService } from "../src/infrastructure/redis/redis.service";

// HTTP-level tests with dependencies faked; see health.integration.spec.ts for real infra.
process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/agentos";
process.env.REDIS_URL = "redis://localhost:6379";
process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";
process.env.BETTER_AUTH_SECRET = "test-secret-".padEnd(40, "x");
process.env.ENCRYPTION_KEY = "test-encryption-key-".padEnd(40, "x");
process.env.AUTH_RATE_LIMIT_ENABLED = "false";

const fakes = { dbUp: true, redisUp: true, workers: 1 };

describe("API HTTP surface", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({
        ping: async () => {
          if (!fakes.dbUp) throw new Error("down");
        },
        $disconnect: async () => undefined,
      })
      .overrideProvider(RedisService)
      .useValue({
        ping: async () => {
          if (!fakes.redisUp) throw new Error("down");
        },
        countKeys: async () => fakes.workers,
      })
      .compile();
    app = moduleRef.createNestApplication({ bodyParser: false });
    configureApp(app, { WEB_BASE_URL: "http://localhost:3000", TRUSTED_PROXIES: ["loopback"] });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => Object.assign(fakes, { dbUp: true, redisUp: true, workers: 1 }));

  it("GET /v1/health returns a contract-valid ok response", async () => {
    const res = await request(app.getHttpServer()).get("/v1/health").expect(200);
    expect(healthResponseSchema.parse(res.body).status).toBe("ok");
  });

  it("GET /v1/health is 200 degraded when no worker is alive", async () => {
    fakes.workers = 0;
    const res = await request(app.getHttpServer()).get("/v1/health").expect(200);
    expect(res.body.status).toBe("degraded");
  });

  it("GET /v1/health is 503 when the database is down", async () => {
    fakes.dbUp = false;
    const res = await request(app.getHttpServer()).get("/v1/health").expect(503);
    expect(healthResponseSchema.parse(res.body).checks.database.status).toBe("down");
  });

  it("GET /v1/health/live never checks dependencies", async () => {
    fakes.dbUp = false;
    fakes.redisUp = false;
    await request(app.getHttpServer()).get("/v1/health/live").expect(200, { status: "ok" });
  });

  it("unknown routes return the error envelope with the request id", async () => {
    const res = await request(app.getHttpServer()).get("/v1/nope").set("x-request-id", "req-abc_123").expect(404);
    expect(res.headers["x-request-id"]).toBe("req-abc_123");
    expect(apiErrorSchema.parse(res.body).error).toMatchObject({ code: "NOT_FOUND", requestId: "req-abc_123" });
  });

  it("replaces malformed inbound request ids", async () => {
    const res = await request(app.getHttpServer()).get("/v1/health/live").set("x-request-id", "bad id <script>");
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("routes are only served under /v1", async () => {
    await request(app.getHttpServer()).get("/health").expect(404);
  });

  it("rejects unauthenticated access to protected routes with the error envelope", async () => {
    const res = await request(app.getHttpServer()).get("/v1/me").expect(401);
    expect(apiErrorSchema.parse(res.body).error.code).toBe("UNAUTHENTICATED");
    await request(app.getHttpServer()).get("/v1/workspaces").expect(401);
  });

  it("sets security headers and restricts CORS to the web origin", async () => {
    const res = await request(app.getHttpServer()).get("/v1/health/live").set("Origin", "http://evil.example");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
  });
});
