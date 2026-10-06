import { describe, expect, it } from "vitest";
import { InvalidConfigError, parseApiEnv } from "./env.schema";

const base = {
  DATABASE_URL: "postgresql://postgres:secret-pw@localhost:5432/agentos",
  REDIS_URL: "redis://localhost:6379",
  BETTER_AUTH_SECRET: "x".repeat(32),
  ENCRYPTION_KEY: "e".repeat(32),
};

describe("parseApiEnv", () => {
  it("applies defaults for optional values", () => {
    const env = parseApiEnv(base);
    expect(env.API_PORT).toBe(4000);
    expect(env.NODE_ENV).toBe("development");
    expect(env.WEB_BASE_URL).toBe("http://localhost:3000");
  });

  it("coerces numeric ports", () => {
    expect(parseApiEnv({ ...base, API_PORT: "4100" }).API_PORT).toBe(4100);
  });

  it("rejects a missing DATABASE_URL", () => {
    expect(() => parseApiEnv({ REDIS_URL: base.REDIS_URL })).toThrow(InvalidConfigError);
  });

  it("rejects a database URL with the wrong protocol", () => {
    expect(() => parseApiEnv({ ...base, DATABASE_URL: "mysql://localhost/x" })).toThrow(/DATABASE_URL/);
  });

  it("parses trusted proxies as a list and defaults to loopback", () => {
    expect(parseApiEnv(base).TRUSTED_PROXIES).toEqual(["loopback"]);
    expect(parseApiEnv({ ...base, TRUSTED_PROXIES: "10.0.0.0/8, 192.0.2.10" }).TRUSTED_PROXIES).toEqual([
      "10.0.0.0/8",
      "192.0.2.10",
    ]);
  });

  it("requires a long enough auth secret", () => {
    expect(() => parseApiEnv({ ...base, BETTER_AUTH_SECRET: "short" })).toThrow(/BETTER_AUTH_SECRET/);
  });

  it("rejects the example placeholder secret in production", () => {
    const placeholder = "replace-with-at-least-32-random-characters-0000";
    expect(() => parseApiEnv({ ...base, NODE_ENV: "production", BETTER_AUTH_SECRET: placeholder })).toThrow(
      /placeholder/,
    );
    expect(parseApiEnv({ ...base, BETTER_AUTH_SECRET: placeholder }).NODE_ENV).toBe("development");
  });

  it("refuses to disable auth rate limiting in production", () => {
    expect(() => parseApiEnv({ ...base, NODE_ENV: "production", AUTH_RATE_LIMIT_ENABLED: "false" })).toThrow(
      /AUTH_RATE_LIMIT_ENABLED/,
    );
  });

  it("does not echo secret values in the error message", () => {
    try {
      parseApiEnv({ ...base, REDIS_URL: "not a url with secret-token-123" });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).toContain("REDIS_URL");
      expect(String(error)).not.toContain("secret-token-123");
    }
  });

  it("requires a strong ENCRYPTION_KEY and real email in production", () => {
    expect(() => parseApiEnv({ ...base, ENCRYPTION_KEY: "short" })).toThrow(/ENCRYPTION_KEY/);
    const prod = { ...base, NODE_ENV: "production", BETTER_AUTH_SECRET: "s".repeat(40), MAIL_TRANSPORT: "console" };
    expect(() => parseApiEnv({ ...prod, ENCRYPTION_KEY: "replace-with-a-managed-secret-in-real-deployments" })).toThrow(
      /ENCRYPTION_KEY/,
    );
    expect(() => parseApiEnv({ ...prod, MAIL_TRANSPORT: "dev" })).toThrow(/MAIL_TRANSPORT/);
    expect(parseApiEnv(prod).MAIL_TRANSPORT).toBe("console");
  });
});
