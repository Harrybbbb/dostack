import { BadRequestException } from "@nestjs/common";

/** Keyset cursor over (createdAt, id): stable under inserts, no OFFSET scans. */
export interface CursorPosition {
  createdAt: Date;
  id: string;
}

export function invalidCursor(): BadRequestException {
  return new BadRequestException({ code: "INVALID_CURSOR", message: "The pagination cursor is invalid." });
}

export function encodeCursor(position: CursorPosition): string {
  return Buffer.from(JSON.stringify([position.createdAt.toISOString(), position.id])).toString("base64url");
}

export function decodeCursor(cursor: string): CursorPosition {
  try {
    const [createdAt, id] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown[];
    const date = new Date(String(createdAt));
    if (typeof id !== "string" || !id || Number.isNaN(date.getTime())) throw new Error("bad cursor");
    return { createdAt: date, id };
  } catch {
    throw invalidCursor();
  }
}

/**
 * Given `limit + 1` rows, returns the page and the cursor for the next one.
 * Fetching one extra row tells us whether another page exists.
 */
export function toPage<Row, Item>(
  rows: Row[],
  limit: number,
  position: (row: Row) => CursorPosition,
  map: (row: Row) => Item,
): { items: Item[]; nextCursor: string | null } {
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows.at(-1);
  return { items: pageRows.map(map), nextCursor: hasMore && last ? encodeCursor(position(last)) : null };
}

/**
 * Keyset cursor for lists with a selectable sort: (sort, sort key, id). The
 * sort is embedded so a cursor from one ordering can't be replayed against
 * another and silently skip rows.
 */
export function encodeSortCursor(sort: string, key: string, id: string): string {
  return Buffer.from(JSON.stringify([sort, key, id])).toString("base64url");
}

export function decodeSortCursor(cursor: string, sort: string): { key: string; id: string } {
  try {
    const [cursorSort, key, id] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown[];
    if (cursorSort !== sort || typeof key !== "string" || typeof id !== "string" || !id) throw new Error("bad cursor");
    return { key, id };
  } catch {
    throw invalidCursor();
  }
}
