import { z } from "@hono/zod-openapi";
import { InvalidCursorError } from "#errors.ts";
import { problemContent } from "#http/openapi/content.ts";

/** Bounds the work of one request; storage takes any `limit`. */
export const MAX_PAGE_LIMIT = 1000;

/** Shape only: storage decodes and validates it. */
export const CursorSchema = z.string().min(1).brand<"Cursor">();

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

/** The 400 of a list operation. Replaces the derived one, so it covers the schema violations too. */
export const INVALID_LIST_OPTIONS = problemContent(
  400,
  "The query is not valid, or `cursor` is not a valid cursor.",
  { "invalid-cursor": { detail: new InvalidCursorError("abc").message } },
);
