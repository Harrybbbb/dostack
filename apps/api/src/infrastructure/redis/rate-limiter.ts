import { type Redis } from "ioredis";

// Fixed window: count requests per key; the first request in a window sets its expiry.
const CONSUME = `
local count = redis.call("incr", KEYS[1])
if count == 1 then redis.call("pexpire", KEYS[1], ARGV[1]) end
local ttl = redis.call("pttl", KEYS[1])
return { count, ttl }`;

/**
 * Atomic rate limiting in Redis, shared by every API process. Used for Better
 * Auth's limits (its `customStorage`) and for run creation.
 */
export class RedisRateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly prefix = "agentos:rate:",
  ) {}

  async consume(
    key: string,
    rule: { window: number; max: number },
  ): Promise<{ allowed: boolean; retryAfter: number | null }> {
    try {
      if (this.redis.status === "wait") await this.redis.connect();
      const [count, ttl] = (await this.redis.eval(CONSUME, 1, `${this.prefix}${key}`, String(rule.window * 1000))) as [
        number,
        number,
      ];
      if (count <= rule.max) return { allowed: true, retryAfter: null };
      return { allowed: false, retryAfter: Math.max(1, Math.ceil(ttl / 1000)) };
    } catch {
      // Fail open: an unavailable Redis must not lock everyone out of signing in.
      return { allowed: true, retryAfter: null };
    }
  }
}
