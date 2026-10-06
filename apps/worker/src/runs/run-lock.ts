import { randomUUID } from "node:crypto";
import { type Redis } from "ioredis";

const LOCK_TTL_MS = 60_000;
const RENEW_EVERY_MS = 20_000;

// Delete / extend only if we still own the lock.
const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;
const EXTEND = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end`;

export const runLockKey = (runId: string) => `agentos:run-lock:${runId}`;

export interface HeldLock {
  release(): Promise<void>;
  /** True if renewal failed (e.g. Redis restarted) and another worker may take over. */
  readonly lost: boolean;
}

/**
 * One executor per run across all workers. The lock expires on its own if a
 * worker dies, so the sweeper can hand the run to another worker.
 */
export async function acquireRunLock(redis: Redis, runId: string): Promise<HeldLock | null> {
  const key = runLockKey(runId);
  const token = randomUUID();
  if ((await redis.set(key, token, "PX", LOCK_TTL_MS, "NX")) !== "OK") return null;
  let lost = false;
  const timer = setInterval(() => {
    redis
      .eval(EXTEND, 1, key, token, String(LOCK_TTL_MS))
      .then((ok) => {
        if (ok !== 1) lost = true;
      })
      .catch(() => {
        lost = true;
      });
  }, RENEW_EVERY_MS);
  return {
    get lost() {
      return lost;
    },
    async release() {
      clearInterval(timer);
      await redis.eval(RELEASE, 1, key, token).catch(() => undefined);
    },
  };
}

export async function isRunLocked(redis: Redis, runId: string): Promise<boolean> {
  return (await redis.exists(runLockKey(runId))) === 1;
}

const SLOT_TTL_MS = 120_000;
// Drop expired leases, keep an existing lease, otherwise take a slot if one is free.
const ACQUIRE_SLOT = `
redis.call("zremrangebyscore", KEYS[1], "-inf", ARGV[1])
if redis.call("zscore", KEYS[1], ARGV[2]) then
  redis.call("zadd", KEYS[1], ARGV[3], ARGV[2])
  return 1
end
if redis.call("zcard", KEYS[1]) < tonumber(ARGV[4]) then
  redis.call("zadd", KEYS[1], ARGV[3], ARGV[2])
  redis.call("pexpire", KEYS[1], ARGV[5])
  return 1
end
return 0`;

export const workspaceSlotsKey = (workspaceId: string) => `agentos:workspace-active-runs:${workspaceId}`;

/**
 * Limits how many runs of one workspace execute at the same time, across all
 * workers. Leases expire on their own if a worker dies. Runs parked for
 * approval release their slot, so waiting never blocks other work.
 */
export async function acquireWorkspaceSlot(
  redis: Redis,
  workspaceId: string,
  runId: string,
  limit: number,
): Promise<HeldLock | null> {
  const key = workspaceSlotsKey(workspaceId);
  const take = async () => {
    const now = Date.now();
    return redis.eval(
      ACQUIRE_SLOT,
      1,
      key,
      String(now),
      runId,
      String(now + SLOT_TTL_MS),
      String(limit),
      String(SLOT_TTL_MS * 2),
    );
  };
  if ((await take()) !== 1) return null;
  let lost = false;
  const timer = setInterval(() => {
    take()
      .then((ok) => {
        if (ok !== 1) lost = true;
      })
      .catch(() => {
        lost = true;
      });
  }, RENEW_EVERY_MS);
  return {
    get lost() {
      return lost;
    },
    async release() {
      clearInterval(timer);
      await redis.zrem(key, runId).catch(() => undefined);
    },
  };
}
