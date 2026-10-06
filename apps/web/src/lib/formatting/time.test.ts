import { describe, expect, it } from "vitest";
import { formatRelative, initials } from "./time";

const now = new Date("2026-10-01T12:00:00.000Z");

describe("formatRelative", () => {
  it.each([
    ["2026-10-01T11:59:50.000Z", "just now"],
    ["2026-10-01T11:57:00.000Z", "3 minutes ago"],
    ["2026-10-01T09:00:00.000Z", "3 hours ago"],
    ["2026-09-30T12:00:00.000Z", "yesterday"],
    ["2026-10-08T12:00:00.000Z", "next week"],
  ])("%s → %s", (iso, expected) => expect(formatRelative(iso, now)).toBe(expected));
});

describe("initials", () => {
  it.each([
    ["Ada Lovelace", "AL"],
    ["grace", "GR"],
    ["  Alan  Mathison Turing ", "AT"],
    ["", "?"],
  ])("%j → %s", (name, expected) => expect(initials(name)).toBe(expected));
});
