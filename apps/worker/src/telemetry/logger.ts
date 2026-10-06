import pino, { type Logger } from "pino";
import { type WorkerEnv } from "../config/env.schema";

export const LOGGER = Symbol("LOGGER");

export function createLogger(env: Pick<WorkerEnv, "LOG_LEVEL" | "NODE_ENV" | "WORKER_ID">): Logger {
  return pino({
    level: env.LOG_LEVEL,
    base: { service: "worker", workerId: env.WORKER_ID },
    transport: env.NODE_ENV === "development" ? { target: "pino-pretty", options: { singleLine: true } } : undefined,
  });
}
