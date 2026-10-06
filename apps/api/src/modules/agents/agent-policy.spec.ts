import { describe, expect, it } from "vitest";
import { canEditAgent } from "./agent-policy";

describe("canEditAgent", () => {
  it.each([
    ["OWNER", "someone-else", true],
    ["ADMIN", "someone-else", true],
    ["MEMBER", "me", true],
    ["MEMBER", "someone-else", false],
    ["MEMBER", null, false],
    ["ADMIN", null, true],
  ] as const)("%s editing an agent created by %s → %s", (role, createdBy, allowed) => {
    expect(canEditAgent({ userId: "me", role }, createdBy)).toBe(allowed);
  });
});
