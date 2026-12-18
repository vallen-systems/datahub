import type { Fragment } from "postgres";
import { InvalidCursorError } from "#errors.ts";
import type { Cursor, ListOptions, Page } from "#types.ts";
import type { Sql } from "./client.ts";

/** base64url of the last row's sort key: a value, so deleting that row skips nothing. */
function encode(key: string): Cursor {
  return Buffer.from(key).toString("base64url") as Cursor;
}

/** Base64 decoding never throws: garbage shows as a non-canonical round trip. `\0` fails in text. */
function decode(cursor: Cursor): string {
  const key = Buffer.from(cursor, "base64url").toString();
  if (encode(key) !== cursor || key.includes("\0")) throw new InvalidCursorError(cursor);
  return key;
}

/** `column` past the cursor's key, or `TRUE` without one. */
export function afterCursor(sql: Sql, column: Fragment, cursor?: Cursor): Fragment {
  return cursor === undefined ? sql`TRUE` : sql`${column} > ${decode(cursor)}`;
}

/** `rows` fetched with `LIMIT limit + 1`: the extra row only says another page follows. */
export function toPage<T>(rows: T[], { limit }: ListOptions, keyOf: (row: T) => string): Page<T> {
  if (rows.length <= limit) return { items: rows };
  const items = rows.slice(0, limit);
  return { items, nextCursor: encode(keyOf(items.at(-1)!)) };
}
