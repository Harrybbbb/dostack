import { describe, expect, it } from "vitest";
import { safeNextPath } from "./redirect";

describe("safeNextPath", () => {
  it.each([
    ["/settings", "/settings"],
    ["/device?user_code=ABCD", "/device?user_code=ABCD"],
    [null, "/"],
    ["", "/"],
    ["https://evil.example", "/"],
    ["//evil.example", "/"],
    ["/\\evil.example", "/"],
    ["javascript:alert(1)", "/"],
    ["/ok\nSet-Cookie: x", "/"],
  ])("%j → %j", (input, expected) => expect(safeNextPath(input)).toBe(expected));
});
