import type { AggregateFn } from "#aggregation.ts";
import type {
  ColumnName,
  EpochMicroseconds,
  FieldColumn,
  Microseconds,
  DatabaseName,
  TableName,
  TagColumn,
} from "#types.ts";

export type TimeRange = {
  from: Temporal.Instant;
  to: Temporal.Instant;
};

/** Per tag column an exact value or any of a list, ANDed across keys; `{}` matches every set. */
export type TagFilter = Record<string, string | string[]>;

export type TimeBuckets = {
  width: Microseconds;
};

/** Exact; unset, the server picks a nice width for about 20 buckets. In the column's unit. */
export type FieldBuckets = {
  width: number;
};

export type Dimension =
  | { kind: "time"; buckets: TimeBuckets }
  | { kind: "field"; column: ColumnName; buckets?: FieldBuckets }
  | { kind: "tag"; column: ColumnName };

export type Aggregation = {
  column: ColumnName;
  fn: AggregateFn;
};

export type Query = {
  database: DatabaseName;
  table: TableName;
  range: TimeRange;
  filters: { tags: TagFilter };
  dimensions: Dimension[];
  /** At least one: the wire schema refuses an empty list, and the SQL needs a scan. */
  aggregations: Aggregation[];
};

/**
 * `count` buckets of `width` from `start`; `end = start + count·width`, exclusive. On time, µs
 * since 1970-01-01T00:00:00Z and a µs width; on a field, the column's unit throughout.
 */
export type Grid = {
  start: number;
  end: number;
  width: number;
  count: number;
};

/**
 * Bucket lower edges, or the values present on a tag.
 * A field's grid is null: no data in range.
 * Grids are in the result because a field's extent comes from the data.
 * Each carries the column it answers, not its name.
 */
export type DimensionResult =
  | { kind: "time"; grid: Grid; values: EpochMicroseconds[] }
  | { kind: "field"; column: FieldColumn; grid: Grid | null; values: number[] }
  | { kind: "tag"; column: TagColumn; values: string[] };

export type AggregationResult = { column: FieldColumn; fn: AggregateFn; values: (number | null)[] };

/**
 * Columnar and sparse: row `i` across every column is one group, and an empty bucket has no row.
 * `dimensions[i]` answers `Query.dimensions[i]`.
 */
export type QueryResult = {
  dimensions: DimensionResult[];
  aggregations: AggregationResult[];
  stats: {
    /** Data points in the groups, summed over all series. */
    points: number;
  };
};
