import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { decodeCursor, decodeSortCursor, encodeCursor, encodeSortCursor, toPage } from "./pagination";

describe("cursor pagination", () => {
  it("round-trips a cursor", () => {
    const position = { createdAt: new Date("2026-10-01T00:00:00.000Z"), id: "abc" };
    expect(decodeCursor(encodeCursor(position))).toEqual(position);
  });

  it.each(["not-base64!", Buffer.from("[1]").toString("base64url"), Buffer.from('["nope","x"]').toString("base64url")])(
    "rejects malformed cursor %s",
    (cursor) => expect(() => decodeCursor(cursor)).toThrow(BadRequestException),
  );

  it("returns a next cursor only when an extra row exists", () => {
    const rows = [1, 2, 3].map((n) => ({ n, createdAt: new Date(n * 1000), id: String(n) }));
    const full = toPage(
      rows,
      2,
      (r) => r,
      (r) => r.n,
    );
    expect(full.items).toEqual([1, 2]);
    expect(decodeCursor(full.nextCursor!).id).toBe("2");
    expect(
      toPage(
        rows,
        3,
        (r) => r,
        (r) => r.n,
      ).nextCursor,
    ).toBeNull();
  });
});

describe("sort cursors", () => {
  it("round-trips a key and id for the same sort", () => {
    expect(decodeSortCursor(encodeSortCursor("name", "Repo Fixer", "id-1"), "name")).toEqual({
      key: "Repo Fixer",
      id: "id-1",
    });
  });

  it("rejects a cursor minted for another sort, or garbage", () => {
    const cursor = encodeSortCursor("name", "a", "id-1");
    expect(() => decodeSortCursor(cursor, "updated")).toThrow(BadRequestException);
    expect(() => decodeSortCursor("%%%", "name")).toThrow(BadRequestException);
  });
});
