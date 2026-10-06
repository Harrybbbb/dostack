import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./test-database";

describe("testDatabaseUrl", () => {
  it("appends _test to the development database name", () => {
    expect(testDatabaseUrl({ DATABASE_URL: "postgresql://u:p@localhost:5432/agentos" })).toBe(
      "postgresql://u:p@localhost:5432/agentos_test",
    );
  });
  it("keeps an existing _test suffix and query parameters", () => {
    expect(testDatabaseUrl({ DATABASE_URL: "postgresql://localhost/agentos_test?sslmode=disable" })).toBe(
      "postgresql://localhost/agentos_test?sslmode=disable",
    );
  });
  it("prefers TEST_DATABASE_URL", () => {
    expect(
      testDatabaseUrl({ DATABASE_URL: "postgresql://localhost/a", TEST_DATABASE_URL: "postgresql://localhost/b" }),
    ).toBe("postgresql://localhost/b");
  });
});
