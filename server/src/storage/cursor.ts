import type { Fragment } from "postgres";
import { decodeCursor, encodeCursor } from "#cursor.ts";
import type { ListOptions, Page } from "#types.ts";
import type { Sql } from "./client.ts";

/** Keyset paging on `column`: `after` the cursor's key (else `TRUE`), and `limit + 1` rows for `toPage`. */
export function keyset(
  sql: Sql,
  column: Fragment,
  page?: ListOptions,
): { after: Fragment; limit: Fragment } {
  return {
    after: page?.cursor === undefined ? sql`TRUE` : sql`${column} > ${decodeCursor(page.cursor)}`,
    limit: page === undefined ? sql`` : sql`LIMIT ${page.limit + 1}`,
  };
}

/** `rows` fetched with `keyset`'s limit: the extra row only says another page follows. */
export function toPage<T>(rows: T[], limit: number, keyOf: (row: T) => string): Page<T> {
  if (rows.length <= limit) return { items: rows };
  const items = rows.slice(0, limit);
  return { items, nextCursor: encodeCursor(keyOf(items.at(-1)!)) };
}
