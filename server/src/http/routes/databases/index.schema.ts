import { z } from "@hono/zod-openapi";
import { AggregateFnSchema } from "#http/aggregation.schema.ts";
import { InstantSchema } from "#http/instant.schema.ts";
import { DatabaseNameSchema, RequestedDatabaseNameSchema } from "#http/name.schema.ts";
import { FIELD_TYPES } from "#types.ts";
import { dedent } from "#utils.ts";

export const TableNameSchema = z.string().min(1).brand<"TableName">();

export const DatabaseParamsSchema = z.object({
  database: RequestedDatabaseNameSchema.openapi({ examples: ["plant-a"] }),
});

export const TableParamsSchema = DatabaseParamsSchema.extend({
  table: TableNameSchema.describe("The name of the table.").openapi({ examples: ["hits"] }),
});

export const CreateDatabaseRequestSchema = z
  .object({
    name: DatabaseNameSchema,
  })
  .openapi("CreateDatabaseRequest");

export const DatabaseSchema = z
  .object({
    name: z.string().describe("The name of the database."),
    createdAt: InstantSchema.describe("When the database was created."),
  })
  .openapi("Database");

export type DatabaseInput = z.input<typeof DatabaseSchema>;

/** Unnamed on purpose: an array component would only add a hop over the item's `$ref`. */
export const DatabaseListSchema = z.array(DatabaseSchema);

export const ColumnSchema = z
  .object({
    name: z.string().describe("The name of the column."),
    kind: z.enum(["field", "tag"]).describe("A field holds values; a tag identifies a series."),
    type: z
      .enum([...FIELD_TYPES, "string"])
      .describe("The type of the values. Only tag columns can have the type `string`."),
    unit: z.string().optional().describe("Unit of the values, free text."),
    description: z.string().optional(),
    preAggregateFn: AggregateFnSchema.optional().describe(
      "The aggregation the client applied before uploading. If absent, the values are raw.",
    ),
  })
  .openapi("Column");

export const TableSchema = z
  .object({
    name: z.string().describe("The name of the table."),
    title: z.string().optional(),
    description: z.string().optional(),
    columns: z.array(ColumnSchema).describe("The columns of the table."),
  })
  .openapi("Table");

export type TableInput = z.input<typeof TableSchema>;

export const TableListSchema = z.array(TableSchema);

const SelectEntrySchema = z.string().min(1).brand<"ColumnName">();

const SelectSchema = z
  .preprocess(
    // Hono passes one key as a string, a repeated one as an array.
    (v) => {
      const entries = typeof v === "string" ? [v] : v;
      return Array.isArray(entries) ? entries.flatMap((s: string) => s.split(",")) : entries;
    },
    z
      .array(SelectEntrySchema)
      .openapi({ uniqueItems: true })
      .refine((names) => new Set(names).size === names.length, {
        message: "must not repeat an entry",
      }),
  )
  .optional()
  .describe(
    dedent`
      The fields to return, in this order. Separate them with commas, repeat the parameter, or both.
      Without \`select\`, the server returns all fields. It always returns \`time\` and the tags.
    `,
  );

export const ReadDataQuerySchema = z
  .strictObject({
    from: InstantSchema.describe("Start of the range, inclusive."),
    // Past the shared example, which as `from` would leave the range empty.
    to: InstantSchema.describe("End of the range, exclusive.").openapi({
      examples: ["2020-01-21T13:50:23.123456Z"],
    }),
    select: SelectSchema,
    format: z
      .enum(["json", "csv"])
      .default("json")
      .describe(
        dedent`
          The body format. CSV always has a header row, also for an empty range, and LF line ends.
          A \`null\` is an empty cell. Whole floats end in \`.0\`.
          Tags are text: to keep a tag such as \`1\` as text, read it as a string (pandas \`dtype\`, DuckDB \`types\`).
        `,
      ),
  })
  .refine(({ from, to }) => Temporal.Instant.compare(from, to) < 0, {
    message: "must be after from",
    path: ["to"],
    // Zod runs it after a field failed too, on the undecoded value.
    when: ({ issues }) => issues.length === 0,
  });

export const DataRowsSchema = z
  .array(
    z
      .object({ time: z.iso.datetime().describe("UTC, with 6 fractional digits.") })
      .catchall(z.union([z.string(), z.number(), z.boolean(), z.null()])),
  )
  .openapi({
    examples: [
      [
        { time: "2026-01-01T00:00:00.000000Z", site: "plant-a", temp: 24.1, on: true },
        { time: "2026-01-01T00:01:00.000000Z", site: "plant-a", temp: null, on: false },
      ],
    ],
  });

export const DataCsvSchema = z.string().openapi({
  examples: [
    "time,site,temp,on\n2026-01-01T00:00:00.000000Z,plant-a,24.1,true\n2026-01-01T00:01:00.000000Z,plant-a,,false\n",
  ],
});
