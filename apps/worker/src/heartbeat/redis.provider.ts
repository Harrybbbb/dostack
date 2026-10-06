import { type Redis } from "ioredis";

export { REDIS } from "../infrastructure/infrastructure.module";

/** The subset of the Redis client the heartbeat needs; keeps tests free of a real server. */
export type HeartbeatRedis = Pick<Redis, "set" | "del">;
