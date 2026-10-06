import { z } from "zod";

/** Status of a single dependency checked by `GET /v1/health`. */
export const dependencyCheckSchema = z.object({
  status: z.enum(["up", "down"]),
  latencyMs: z.number().nonnegative().optional(),
  /** Short, non-sensitive failure reason. Never contains connection strings. */
  error: z.string().max(200).optional(),
});

export const workersCheckSchema = z.object({
  status: z.enum(["up", "down"]),
  /** Number of workers with a live (unexpired) heartbeat. */
  count: z.number().int().nonnegative(),
});

/**
 * `ok`: all dependencies up.
 * `degraded`: API can serve requests but no worker is alive (runs would queue).
 * `down`: a required dependency (database or redis) is unreachable.
 */
export const healthStatusSchema = z.enum(["ok", "degraded", "down"]);

export const healthResponseSchema = z.object({
  status: healthStatusSchema,
  version: z.string(),
  uptimeSeconds: z.number().nonnegative(),
  timestamp: z.iso.datetime(),
  checks: z.object({
    database: dependencyCheckSchema,
    redis: dependencyCheckSchema,
    workers: workersCheckSchema,
  }),
});

export type DependencyCheck = z.infer<typeof dependencyCheckSchema>;
export type WorkersCheck = z.infer<typeof workersCheckSchema>;
export type HealthStatus = z.infer<typeof healthStatusSchema>;
export type HealthResponse = z.infer<typeof healthResponseSchema>;
