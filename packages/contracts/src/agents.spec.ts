import { describe, expect, it } from "vitest";
import {
  agentListQuerySchema,
  createAgentRequestSchema,
  duplicateAgentRequestSchema,
  updateAgentRequestSchema,
} from "./agents";

const paths = (result: { error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.error?.issues.map((issue) => issue.path.join(".")) ?? [];

describe("createAgentRequestSchema", () => {
  it("needs only a name and a description, trimmed", () => {
    expect(
      createAgentRequestSchema.parse({ name: "  Desktop agent ", description: " Works in my Mac apps. " }),
    ).toEqual({ name: "Desktop agent", description: "Works in my Mac apps." });
  });

  it("requires both, with clear messages", () => {
    const result = createAgentRequestSchema.safeParse({ name: " ", description: "" });
    expect(paths(result)).toEqual(["name", "description"]);
    expect(result.error?.issues[1]?.message).toBe("Describe what this agent does.");
  });

  it("limits the description length", () => {
    expect(createAgentRequestSchema.safeParse({ name: "A", description: "x".repeat(2001) }).success).toBe(false);
  });

  it("rejects unknown keys such as the old config fields", () => {
    const result = createAgentRequestSchema.safeParse({ name: "A", description: "B", config: { tools: [] } });
    expect(result.success).toBe(false);
  });
});

describe("updateAgentRequestSchema", () => {
  it("requires a name or a description", () => {
    expect(updateAgentRequestSchema.safeParse({}).success).toBe(false);
    expect(updateAgentRequestSchema.safeParse({ expectedVersion: 2 }).success).toBe(false);
    expect(updateAgentRequestSchema.safeParse({ name: "New" }).success).toBe(true);
    expect(updateAgentRequestSchema.safeParse({ description: "" }).success).toBe(false);
  });
});

describe("duplicateAgentRequestSchema", () => {
  it("accepts an empty body", () => {
    expect(duplicateAgentRequestSchema.parse(undefined)).toEqual({});
    expect(duplicateAgentRequestSchema.parse({ name: "Copy" })).toEqual({ name: "Copy" });
  });
});

describe("agentListQuerySchema", () => {
  it("defaults to active agents, most recently updated first", () => {
    expect(agentListQuerySchema.parse({})).toEqual({ limit: 50, status: "ACTIVE", sort: "updated" });
  });
  it("treats a blank search as no search", () => {
    expect(agentListQuerySchema.parse({ q: "   " }).q).toBeUndefined();
  });
});
