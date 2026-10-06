import { describe, expect, it, vi } from "vitest";
import { type PrismaService } from "../../infrastructure/database/prisma.service";
import { type RedisService } from "../../infrastructure/redis/redis.service";
import { HealthService, overallStatus } from "./health.service";

function makeService(opts: { db?: () => Promise<void>; redis?: () => Promise<void>; workers?: () => Promise<number> }) {
  const prisma = { ping: opts.db ?? (async () => undefined) } as unknown as PrismaService;
  const redis = {
    ping: opts.redis ?? (async () => undefined),
    countKeys: opts.workers ?? (async () => 1),
  } as unknown as RedisService;
  return new HealthService(prisma, redis);
}

describe("overallStatus", () => {
  const up = { status: "up" as const };
  const down = { status: "down" as const };
  it("is ok when everything is up", () => expect(overallStatus(up, up, { status: "up", count: 1 })).toBe("ok"));
  it("is degraded when no worker is alive", () =>
    expect(overallStatus(up, up, { status: "down", count: 0 })).toBe("degraded"));
  it("is down when the database is down", () =>
    expect(overallStatus(down, up, { status: "up", count: 1 })).toBe("down"));
  it("is down when redis is down", () => expect(overallStatus(up, down, { status: "down", count: 0 })).toBe("down"));
});

describe("HealthService.check", () => {
  it("reports all dependencies up with worker count", async () => {
    const result = await makeService({ workers: async () => 3 }).check();
    expect(result.status).toBe("ok");
    expect(result.checks.workers).toEqual({ status: "up", count: 3 });
    expect(result.checks.database.status).toBe("up");
  });

  it("hides driver error details that may contain credentials", async () => {
    const result = await makeService({
      db: async () => {
        throw new Error("connect ECONNREFUSED postgresql://postgres:hunter2@db:5432");
      },
    }).check();
    expect(result.status).toBe("down");
    expect(result.checks.database).toMatchObject({ status: "down", error: "unreachable" });
    expect(JSON.stringify(result)).not.toContain("hunter2");
  });

  it("skips the worker scan when redis is down", async () => {
    let scanned = false;
    const result = await makeService({
      redis: async () => {
        throw new Error("boom");
      },
      workers: async () => {
        scanned = true;
        return 5;
      },
    }).check();
    expect(scanned).toBe(false);
    expect(result.checks.workers).toEqual({ status: "down", count: 0 });
  });

  it("marks a hanging dependency as timed out", async () => {
    vi.useFakeTimers();
    try {
      const pending = makeService({ db: () => new Promise(() => undefined) }).check();
      await vi.advanceTimersByTimeAsync(2_500);
      const result = await pending;
      expect(result.checks.database).toMatchObject({ status: "down", error: "timed out" });
    } finally {
      vi.useRealTimers();
    }
  });
});
