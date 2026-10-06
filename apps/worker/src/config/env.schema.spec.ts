import { describe, expect, it } from "vitest";
import { InvalidConfigError, parseWorkerEnv } from "./env.schema";

const base = { REDIS_URL: "redis://localhost:6379", DATABASE_URL: "postgresql://u:p@localhost:5432/agentos" };

describe("parseWorkerEnv", () => {
  it("generates a worker id when none is configured", () => {
    const env = parseWorkerEnv(base);
    expect(env.WORKER_ID).toMatch(/^[A-Za-z0-9._-]+$/);
  });

  it("generates distinct ids for separate parses", () => {
    expect(parseWorkerEnv(base).WORKER_ID).not.toBe(parseWorkerEnv(base).WORKER_ID);
  });

  it("rejects worker ids that are unsafe as Redis keys", () => {
    expect(() => parseWorkerEnv({ ...base, WORKER_ID: "a b*" })).toThrow(/WORKER_ID/);
  });

  it("requires REDIS_URL and DATABASE_URL", () => {
    expect(() => parseWorkerEnv({})).toThrow(InvalidConfigError);
    expect(() => parseWorkerEnv({ REDIS_URL: base.REDIS_URL })).toThrow(/DATABASE_URL/);
  });

  it("treats blank provider keys as unset and applies runtime defaults", () => {
    const env = parseWorkerEnv({ ...base, OPENAI_API_KEY: "  ", TYPESAFE_API_KEY: "" });
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.TYPESAFE_API_KEY).toBeUndefined();
    expect(env).toMatchObject({ TYPESAFE_MODEL: "jev-latest", RUN_TIMEOUT_SECONDS: 1800, WORKER_CONCURRENCY: 2 });
  });

  it("never echoes values in errors", () => {
    try {
      parseWorkerEnv({ ...base, DATABASE_URL: "mysql://secret-password@host/db" });
      throw new Error("expected failure");
    } catch (error) {
      expect(String(error)).toContain("DATABASE_URL");
      expect(String(error)).not.toContain("secret-password");
    }
  });
});
