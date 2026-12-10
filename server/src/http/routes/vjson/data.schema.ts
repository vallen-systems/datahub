import { z } from "@hono/zod-openapi";
import { InstantSchema } from "#http/instant.schema.ts";
import { dedent } from "#utils.ts";

const ConflictModeSchema = z
  .preprocess((v) => (typeof v === "string" ? v.toLowerCase() : v), z.enum(["ignore"]))
  .describe(
    dedent`
    The server ignores a value if it already has a value for that column and timestamp. \`success\` does not count a row without new values.
    The only mode is \`ignore\`, in upper or lower case.
    `,
  );

/**
 * The Vallen Dashboard Uploader sends a bare integer for ids a setup can only declare as text.
 * The preprocess converts it back and keeps the hack out of the published schema.
 */
const VirtualChannelIdRefSchema = z.preprocess(
  (v) => (typeof v === "number" && Number.isSafeInteger(v) ? String(v) : v),
  z.string().brand<"TableName">().describe("The ID of the virtual channel."),
);

// `[VirtualChannelId, AbsDateTime, ...values]`
const UploadDataRowSchema = z
  .tuple([VirtualChannelIdRefSchema, InstantSchema], z.number().nullable())
  .describe(
    dedent`
    The virtual channel ID, the timestamp, and one value per \`attributes\` entry after \`AbsDateTime\`, in order. To omit a value, send \`null\`.
    If a row has a different number of values, the server returns an \`error\` for that virtual channel and stores none of its rows.
    `,
  )
  // The generator reads a tuple's prefix only, so the rest schema is spelled out here. `items`
  // constrains only the elements after `prefixItems`, so the two prefix types stay out of it.
  .openapi("VjsonUploadDataRow", {
    items: { type: ["number", "null"] },
    minItems: 2,
    examples: [["hits", "2020-01-21T12:50:23Z", 79.23, 67, 233571.15]],
  });

// Compiled: the hottest parse, and a large upload allocates about half as much.
// Strict, so a change the compiler cannot model fails at import instead of silently slowing down.
export const UploadDataRequestSchema = z.compile(
  z
    .object({
      conflict: ConflictModeSchema.default("ignore"),
      data: z.array(UploadDataRowSchema).describe("Rows to store, in any order."),
    })
    .describe("The rows to store.")
    .openapi("VjsonUploadDataRequest", {
      examples: [
        {
          data: [
            ["hits", "2020-01-21T12:50:23Z", 79.23, 67, 233571.15],
            ["hits", "2020-01-21T12:52:23Z", 73.52, 53, 74269.43],
          ],
        },
      ],
    }),
  { strict: true },
);

export const UploadDataResponseSchema = z
  .record(
    z.string(),
    z.union([
      z.object({ success: z.int().describe("Number of stored rows.") }),
      z.object({
        error: z
          .string()
          .describe("Why the server stored no rows of this virtual channel. Correct the rows."),
      }),
    ]),
  )
  .describe(
    dedent`
    The result for each virtual channel, keyed by the IDs in the request.
    An \`error\` for one virtual channel does not stop the others.
    `,
  )
  .openapi("VjsonUploadDataResponse", {
    examples: [{ hits: { success: 2 }, events: { error: 'Unknown virtual channel "events"' } }],
  });
export type UploadDataResponse = z.infer<typeof UploadDataResponseSchema>;
