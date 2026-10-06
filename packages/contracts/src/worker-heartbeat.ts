import { z } from "zod";
import { workerRuntimeSchema } from "./platform";

/**
 * Workers publish a heartbeat under `${WORKER_HEARTBEAT_KEY_PREFIX}${workerId}`
 * with a TTL. A key that exists is a live worker; expiry means the worker is
 * gone (crashed or stopped) without needing an explicit deregistration.
 */
export const WORKER_HEARTBEAT_KEY_PREFIX = "agentos:workers:";
export const WORKER_HEARTBEAT_INTERVAL_MS = 10_000;
export const WORKER_HEARTBEAT_TTL_SECONDS = 30;

export const workerHeartbeatSchema = z.object({
  /** What this worker can do (providers configured, capabilities usable). Absent on older workers. */
  runtime: workerRuntimeSchema.optional(),
  workerId: z.string().min(1),
  hostname: z.string(),
  pid: z.number().int(),
  version: z.string(),
  startedAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime(),
});

export type WorkerHeartbeat = z.infer<typeof workerHeartbeatSchema>;

export function workerHeartbeatKey(workerId: string): string {
  return `${WORKER_HEARTBEAT_KEY_PREFIX}${workerId}`;
}
