import { z } from "@hono/zod-openapi";
import { isCursor } from "#cursor.ts";

/** Bounds the work of one request; storage takes any positive `limit`. */
export const MAX_PAGE_LIMIT = 1000;

/** Refined, not transformed: the MCP bridge re-encodes inputs. `min(1)`: `""` round-trips. */
export const CursorSchema = z
  .string()
  .min(1)
  .refine(isCursor, { error: "Not a `nextCursor` from this API" })
  .brand<"Cursor">();

/** Coerced, not transformed: it arrives as a string, and the MCP bridge re-encodes it. */
export const ListOptionsSchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_LIMIT)
    .default(100)
    .describe("The maximum number of items to return."),
  cursor: CursorSchema.optional().describe("The `nextCursor` of the previous page."),
});

/** No component name: a shared one would resolve every item type to the first. */
export function pageOf<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item),
    nextCursor: z
      .string()
      .optional()
      .describe("Pass as `cursor` for the next page; absent on the last."),
  });
}
