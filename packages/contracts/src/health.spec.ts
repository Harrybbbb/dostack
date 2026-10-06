import { describe, expect, it } from "vitest";
import { healthResponseSchema } from "./health";
import { workerHeartbeatKey, WORKER_HEARTBEAT_KEY_PREFIX } from "./worker-heartbeat";

const valid = {
  status: "ok",
  version: "0.0.0",
  uptimeSeconds: 12.5,
  timestamp: "2026-10-01T12:00:00.000Z",
  checks: {
    database: { status: "up", latencyMs: 3 },
    redis: { status: "up", latencyMs: 1 },
    workers: { status: "up", count: 2 },
  },
};

describe("healthResponseSchema", () => {
  it("accepts a well-formed response", () => {
    expect(healthResponseSchema.parse(valid)).toEqual(valid);
  });

  it("rejects unknown statuses", () => {
    expect(healthResponseSchema.safeParse({ ...valid, status: "fine" }).success).toBe(false);
  });

  it("rejects negative worker counts", () => {
    const bad = { ...valid, checks: { ...valid.checks, workers: { status: "up", count: -1 } } };
    expect(healthResponseSchema.safeParse(bad).success).toBe(false);
  });
});

describe("workerHeartbeatKey", () => {
  it("namespaces worker ids under the shared prefix", () => {
    expect(workerHeartbeatKey("abc")).toBe(`${WORKER_HEARTBEAT_KEY_PREFIX}abc`);
  });
});
