import { z } from "zod";
import { AggregateFnSchema } from "#http/aggregation.schema.ts";
import { InstantSchema } from "#http/instant.schema.ts";
import { RequestedDatabaseNameSchema } from "#http/name.schema.ts";

/** The grids a response's frame meta carries, per dimension. */
export type { Grid } from "#storage/index.ts";

export const TableNameSchema = z.string().min(1).brand<"TableName">();
const ColumnNameSchema = z.string().min(1).brand<"ColumnName">();

/** Per tag column an exact value or any of a list; an empty value matches nothing, so it is a typo. */
const TagFilterSchema = z.record(
  ColumnNameSchema,
  z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
);
export type TagFilter = z.infer<typeof TagFilterSchema>;
export type TagFilterInput = z.input<typeof TagFilterSchema>;

/** Exact, in the column's unit; unset, the server picks a nice width for about 20 buckets. */
const FieldBucketsSchema = z.strictObject({ width: z.number().positive() });

/** Time takes its width from Grafana's Interval, per request. */
const DimensionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("time") }),
  z.strictObject({
    kind: z.literal("field"),
    column: ColumnNameSchema,
    buckets: FieldBucketsSchema.optional(),
  }),
  z.strictObject({ kind: z.literal("tag"), column: ColumnNameSchema }),
]);
export type Dimension = z.infer<typeof DimensionSchema>;
export type DimensionInput = z.input<typeof DimensionSchema>;

const AggregationSchema = z.strictObject({ column: ColumnNameSchema, fn: AggregateFnSchema });
export type Aggregation = z.infer<typeof AggregationSchema>;
export type AggregationInput = z.input<typeof AggregationSchema>;

/** What the query editor authors; persisted in the panel's dashboard JSON, so it is versioned. */
export const QuerySpecSchema = z
  .strictObject({
    version: z.literal(1),
    database: RequestedDatabaseNameSchema,
    table: TableNameSchema,
    filters: z.strictObject({ tags: TagFilterSchema.optional() }).optional(),
    dimensions: z.array(DimensionSchema).max(8).optional(),
    aggregations: z.array(AggregationSchema).min(1).max(16),
  })
  .refine((spec) => (spec.dimensions ?? []).filter((d) => d.kind === "time").length <= 1, {
    message: "At most one time dimension",
  })
  .refine(
    (spec) => {
      const dimensions = spec.dimensions ?? [];
      const fields = dimensions.filter((d) => d.kind === "field").length;
      return fields <= (dimensions.some((d) => d.kind === "time") ? 1 : 2);
    },
    { message: "At most two field dimensions, and one beside a time dimension" },
  )
  .refine(
    (spec) => {
      const columns = (spec.dimensions ?? []).flatMap((d) => (d.kind === "time" ? [] : [d.column]));
      return new Set(columns).size === columns.length;
    },
    { message: "A column may take part in only one dimension" },
  )
  .refine(
    (spec) => {
      const keys = spec.aggregations.map((a) => `${a.fn}(${a.column})`);
      return new Set(keys).size === keys.length;
    },
    { message: "Two aggregations may not share a column and a function" },
  );
export type QuerySpec = z.infer<typeof QuerySpecSchema>;
/** The spec as authored: brands apply to parsed output only. */
export type QuerySpecInput = z.input<typeof QuerySpecSchema>;

/** The panel the user aims at, not a frame type; absent, the spec's shape decides. */
export const FormatSchema = z.enum(["timeseries", "table", "histogram", "heatmap"]);
export type Format = z.infer<typeof FormatSchema>;

/** Presentation: persisted beside the spec, applied to the frame only. */
const ViewSchema = z.strictObject({ format: FormatSchema.optional() });
export type View = z.infer<typeof ViewSchema>;

/** The spec and its view, plus the per-request execution context the panel never persists. */
export const QueryRequestSchema = z
  .strictObject({
    spec: QuerySpecSchema,
    view: ViewSchema.optional(),
    /** Grafana's range: it includes `to`, at ms precision. */
    range: z.strictObject({ from: InstantSchema, to: InstantSchema }),
    /** Grafana's Interval: the time buckets' width. */
    intervalMs: z.number().int().positive().brand<"Milliseconds">(),
  })
  .refine(({ range }) => Temporal.Instant.compare(range.from, range.to) < 0, {
    message: "range.from must be before range.to",
  });
