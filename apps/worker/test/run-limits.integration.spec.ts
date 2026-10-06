import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadDotEnv } from "../src/config/load-env";
import { acquireRunLock, acquireWorkspaceSlot, isRunLocked, workspaceSlotsKey } from "../src/runs/run-lock";

describe.runIf(process.env.AGENTOS_INTEGRATION === "1")("run locks and workspace slots against real Redis", () => {
  let redis: Redis;
  const ws = `test-ws-${process.pid}-${Date.now()}`;

  beforeAll(() => {
    loadDotEnv();
    redis = new Redis(process.env.REDIS_URL!);
  });
  afterAll(async () => {
    await redis.del(workspaceSlotsKey(ws));
    await redis.quit();
  });

  it("lets only one executor hold a run", async () => {
    const runId = `run-${Date.now()}`;
    const first = await acquireRunLock(redis, runId);
    expect(first).not.toBeNull();
    expect(await acquireRunLock(redis, runId)).toBeNull();
    expect(await isRunLocked(redis, runId)).toBe(true);
    await first!.release();
    expect(await isRunLocked(redis, runId)).toBe(false);
    const again = await acquireRunLock(redis, runId);
    expect(again).not.toBeNull();
    await again!.release();
  });

  it("caps concurrent runs per workspace and frees slots on release", async () => {
    const a = await acquireWorkspaceSlot(redis, ws, "a", 2);
    const b = await acquireWorkspaceSlot(redis, ws, "b", 2);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(await acquireWorkspaceSlot(redis, ws, "c", 2)).toBeNull();
    // Re-acquiring an existing lease is allowed (a resumed run keeps its slot).
    const aAgain = await acquireWorkspaceSlot(redis, ws, "a", 2);
    expect(aAgain).not.toBeNull();
    await aAgain!.release();
    await b!.release();
    const c = await acquireWorkspaceSlot(redis, ws, "c", 2);
    expect(c).not.toBeNull();
    await c!.release();
    await a!.release();
  });

  it("reclaims slots whose lease expired (a crashed worker)", async () => {
    const key = workspaceSlotsKey(ws);
    await redis.zadd(key, String(Date.now() - 1_000), "crashed-1", String(Date.now() - 1_000), "crashed-2");
    const slot = await acquireWorkspaceSlot(redis, ws, "fresh", 2);
    expect(slot).not.toBeNull();
    expect(await redis.zrange(key, 0, -1)).toEqual(["fresh"]);
    await slot!.release();
  });
});
