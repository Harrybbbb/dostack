import { describe, expect, it } from "vitest";
import { canAddMember, canChangeRole, canRemoveMember } from "./member-policy";

describe("canAddMember", () => {
  it.each([
    ["OWNER", "ADMIN", true],
    ["OWNER", "MEMBER", true],
    ["ADMIN", "MEMBER", true],
    ["ADMIN", "ADMIN", false],
    ["MEMBER", "MEMBER", false],
  ] as const)("%s adding %s → %s", (actor, role, allowed) => expect(canAddMember(actor, role)).toBe(allowed));
});

describe("canChangeRole", () => {
  it.each([
    ["OWNER", "ADMIN", true],
    ["OWNER", "MEMBER", true],
    ["OWNER", "OWNER", false],
    ["ADMIN", "MEMBER", false],
    ["MEMBER", "MEMBER", false],
  ] as const)("%s changing a %s → %s", (actor, target, allowed) => expect(canChangeRole(actor, target)).toBe(allowed));
});

describe("canRemoveMember", () => {
  const u = (userId: string, role: "OWNER" | "ADMIN" | "MEMBER") => ({ userId, role });
  it("never removes the owner, even by themselves", () => {
    expect(canRemoveMember(u("o", "OWNER"), u("o", "OWNER"))).toBe(false);
    expect(canRemoveMember(u("a", "ADMIN"), u("o", "OWNER"))).toBe(false);
  });
  it("lets anyone else leave", () => {
    expect(canRemoveMember(u("m", "MEMBER"), u("m", "MEMBER"))).toBe(true);
    expect(canRemoveMember(u("a", "ADMIN"), u("a", "ADMIN"))).toBe(true);
  });
  it("lets owners remove anyone else and admins remove members only", () => {
    expect(canRemoveMember(u("o", "OWNER"), u("a", "ADMIN"))).toBe(true);
    expect(canRemoveMember(u("a", "ADMIN"), u("m", "MEMBER"))).toBe(true);
    expect(canRemoveMember(u("a", "ADMIN"), u("b", "ADMIN"))).toBe(false);
    expect(canRemoveMember(u("m", "MEMBER"), u("n", "MEMBER"))).toBe(false);
  });
});
