import type { Cursor } from "./types.ts";

/** base64url of the last row's sort key: a value, so deleting that row skips nothing. */
export function encodeCursor(key: string): Cursor {
  return Buffer.from(key).toString("base64url") as Cursor;
}

/** Trusting: check untrusted input with `isCursor` first. */
export function decodeCursor(cursor: Cursor): string {
  return Buffer.from(cursor, "base64url").toString();
}

/** Base64 decoding never throws: garbage shows as a non-canonical round trip. `\0` fails in text. */
export function isCursor(value: string): boolean {
  const key = decodeCursor(value as Cursor);
  return encodeCursor(key) === value && !key.includes("\0");
}
