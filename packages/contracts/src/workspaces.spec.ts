import { describe, expect, it } from "vitest";
import { addMemberRequestSchema, createWorkspaceRequestSchema, slugify, workspaceSlugSchema } from "./workspaces";

describe("workspaceSlugSchema", () => {
  it.each(["abc", "my-team", "a1-b2-c3"])("accepts %s", (slug) => {
    expect(workspaceSlugSchema.safeParse(slug).success).toBe(true);
  });

  it.each(["ab", "-abc", "abc-", "ABC", "a--b", "a_b", "x".repeat(49)])("rejects %s", (slug) => {
    expect(workspaceSlugSchema.safeParse(slug).success).toBe(false);
  });
});

describe("slugify", () => {
  it.each([
    ["Acme Robotics", "acme-robotics"],
    ["Ada's workspace", "adas-workspace"],
    ["  Ünïcödé Team!! ", "unicode-team"],
    ["AI", "workspace-ai"],
    ["!!!", "workspace"],
  ])("slugifies %j to %s", (name, slug) => {
    expect(slugify(name)).toBe(slug);
    expect(workspaceSlugSchema.safeParse(slug).success).toBe(true);
  });

  it("keeps long names within the slug limit", () => {
    expect(workspaceSlugSchema.safeParse(slugify("a ".repeat(100))).success).toBe(true);
  });
});

describe("request schemas", () => {
  it("trims workspace names and rejects blanks", () => {
    expect(createWorkspaceRequestSchema.parse({ name: "  Team  " }).name).toBe("Team");
    expect(createWorkspaceRequestSchema.safeParse({ name: "   " }).success).toBe(false);
  });

  it("never allows granting OWNER", () => {
    expect(addMemberRequestSchema.safeParse({ email: "a@b.co", role: "OWNER" }).success).toBe(false);
  });

  it("normalises member emails and defaults the role", () => {
    expect(addMemberRequestSchema.parse({ email: "Ada@Example.COM" })).toEqual({
      email: "ada@example.com",
      role: "MEMBER",
    });
  });
});
