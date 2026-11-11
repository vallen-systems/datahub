import { resolveAggregateFn, type AggregateFn } from "#aggregation.ts";
import { QueryTooLargeError, UnknownDatabaseError, UnknownTableError } from "#errors.ts";
import type { Column, ColumnName, FieldColumn, TagColumn } from "#types.ts";
import { toEpochMicroseconds } from "#utils.ts";
import { abortable, single, type Sql } from "../client.ts";
import { requireColumn, resolveTables } from "../tables.ts";
import { matchTagSets, type TagSetRow } from "../tags.ts";
import type { ColumnId, TagSetId } from "../types.ts";
import { fieldGrid, timeGrid } from "./grid.ts";
import type { Grid, Query, TimeRange } from "./types.ts";

/** Rows × fields: what the aggregation scan emits. */
const MAX_CELLS = 1_000_000;

/** The frame's width. Grafana takes 100 000 rows of one field, never one row of 100 000. */
const MAX_FIELDS = 1_000;

/** Listed, not a range: the `column_type` enum interleaves the floats. */
const INTEGER_TYPES = new Set(["int16", "uint16", "int32", "uint32", "int64", "uint64", "bool"]);

/** Averaging pre-aggregations turn whole numbers into fractions, so the column no longer is one. */
function isInteger(column: FieldColumn): boolean {
  return (
    INTEGER_TYPES.has(column.type) &&
    !["avg", "var", "stddev"].includes(column.preAggregateFn ?? "")
  );
}

/** The tag sets sharing one value of a tag dimension's column. */
type TagGroup = {
  value: string;
  tagSetIds: TagSetId[];
};

/** A field's grid is null where no row is in range. See `answersEmpty`. */
type ResolvedDimension =
  | { kind: "time"; grid: Grid }
  | { kind: "field"; column: FieldColumn; columnId: ColumnId; grid: Grid | null }
  | { kind: "tag"; column: TagColumn; groups: TagGroup[] };

type ResolvedAggregation = {
  column: FieldColumn;
  columnId: ColumnId;
  /** The user's. */
  fn: AggregateFn;
  /** Reaggregation-resolved: a stored count arrives as "sum". */
  sqlFn: AggregateFn;
};

export type ResolvedQuery = {
  range: TimeRange;
  /** The table's sets matching the filter; empty under `everyTagSet`, where none was fetched. */
  tagSets: TagSetRow[];
  /** No filter and no set dropped: the scans need no `tag_set_id` qual. */
  everyTagSet: boolean;
  dimensions: ResolvedDimension[];
  aggregations: ResolvedAggregation[];
};

/** Nothing can match, so no SQL runs: the result is its columns with no values. */
export function answersEmpty(resolved: ResolvedQuery): boolean {
  if (!resolved.everyTagSet && resolved.tagSets.length === 0) return true;
  return resolved.dimensions.some((dim) => dim.kind === "field" && dim.grid === null);
}

/** The catalog read, the tag-set match, the extent scans, the grids and every refusal. */
export async function resolveQuery(
  sql: Sql,
  query: Query,
  signal?: AbortSignal,
): Promise<ResolvedQuery> {
  const tagDimensions = query.dimensions.filter((dim) => dim.kind === "tag");
  const filtered = Object.keys(query.filters.tags).length > 0;
  const table = (await resolveTables(sql, query.database, [query.table])).get(query.table);
  if (!table) {
    const [db] = await sql`SELECT FROM databases WHERE name = ${query.database}`;
    throw db ? new UnknownTableError(query.table) : new UnknownDatabaseError(query.database);
  }
  const resolveColumn = <K extends Column["kind"]>(name: ColumnName, kind: K) =>
    requireColumn(table, query.table, name, kind);

  // Every refusal before a scan pays for it.
  for (const key of Object.keys(query.filters.tags)) resolveColumn(key as ColumnName, "tag");
  const aggregations = query.aggregations.map((agg): ResolvedAggregation => {
    const { column, columnId } = resolveColumn(agg.column, "field");
    return {
      column,
      columnId,
      fn: agg.fn,
      sqlFn: resolveAggregateFn(agg.fn, column.preAggregateFn),
    };
  });
  const fieldColumns = new Map(
    query.dimensions.flatMap((dim) =>
      dim.kind === "field" ? [[dim.column, resolveColumn(dim.column, "field")] as const] : [],
    ),
  );
  const tagColumns = new Map(
    tagDimensions.map((dim) => [dim.column, resolveColumn(dim.column, "tag").column]),
  );

  let tagSets: TagSetRow[] = [];
  let everyTagSet = true;
  // Without a filter and without a breakout nothing reads the list, and a table can hold 50 000.
  if (filtered || tagDimensions.length > 0) {
    const matched = await matchTagSets(sql, query.database, query.table, query.filters.tags);
    // A set missing a breakout's key belongs to no group.
    tagSets = matched.filter((set) =>
      tagDimensions.every((dim) => Object.hasOwn(set.tags, dim.column)),
    );
    everyTagSet = !filtered && tagSets.length === matched.length;
  }

  const groupsOf = (column: ColumnName): TagGroup[] =>
    [...Map.groupBy(tagSets, (set) => set.tags[column]!)]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([value, sets]) => ({ value, tagSetIds: sets.map((set) => set.id) }));

  // A scan only makes sense while some set takes part; otherwise the result is empty anyway.
  const participates = everyTagSet || tagSets.length > 0;
  const extents =
    participates && fieldColumns.size > 0
      ? await dataExtents(
          sql,
          [...fieldColumns.values()].map((c) => c.columnId),
          query.range,
          everyTagSet ? null : tagSets.map((set) => set.id),
          signal,
        )
      : new Map<ColumnId, Extent>();
  const from = toEpochMicroseconds(query.range.from);
  const to = toEpochMicroseconds(query.range.to);

  const dimensions = query.dimensions.map((dim): ResolvedDimension => {
    switch (dim.kind) {
      case "time":
        return { kind: "time", grid: timeGrid(dim.buckets.width, from, to) };
      case "tag":
        return { kind: "tag", column: tagColumns.get(dim.column)!, groups: groupsOf(dim.column) };
      case "field": {
        const { column, columnId } = fieldColumns.get(dim.column)!;
        const extent = extents.get(columnId);
        const grid =
          extent && fieldGrid(dim.buckets?.width, extent.min, extent.max, isInteger(column));
        return { kind: "field", column, columnId, grid: grid ?? null };
      }
    }
  });

  // The distinct value combinations of the tag dimensions, one without a breakout.
  const groups =
    tagDimensions.length === 0
      ? 1
      : new Set(
          tagSets.map((set) => JSON.stringify(tagDimensions.map((dim) => set.tags[dim.column]))),
        ).size;

  const timeBuckets = dimensions.reduce(
    (count, dim) => (dim.kind === "time" ? count * dim.grid.count : count),
    1,
  );
  // A field dimension without a grid counts 0, so the query answers empty instead of refusing.
  const fieldBuckets = dimensions.reduce(
    (count, dim) => (dim.kind === "field" ? count * (dim.grid?.count ?? 0) : count),
    1,
  );

  const cells = timeBuckets * fieldBuckets * groups * aggregations.length;
  if (cells > MAX_CELLS) {
    throw new QueryTooLargeError(
      `${cells} cells over the ${MAX_CELLS} ceiling; widen the time buckets, widen the field buckets,` +
        ` narrow the range or filter the tags`,
    );
  }

  // A time dimension makes the rows, so a field dimension's buckets pivot into the frame's width.
  const hasTime = dimensions.some((dim) => dim.kind === "time");
  const fields = groups * aggregations.length * (hasTime ? fieldBuckets : 1);
  if (fields > MAX_FIELDS) {
    throw new QueryTooLargeError(
      `${fields} fields over the ${MAX_FIELDS} ceiling; filter the tags, drop a breakout` +
        ` or widen the field buckets`,
    );
  }

  return { range: query.range, tagSets, everyTagSet, dimensions, aggregations };
}

type Extent = { min: number; max: number };

/**
 * Each column's extent over the range and the sets; absent where no row is in it. One statement
 * per column, not one `GROUP BY column_id`: on compressed chunks a lone `min`/`max` reads the
 * batch metadata (measured 0.15 ms against 25 ms for the grouped form).
 */
async function dataExtents(
  sql: Sql,
  columns: ColumnId[],
  range: TimeRange,
  tagSetIds: TagSetId[] | null,
  signal?: AbortSignal,
): Promise<Map<ColumnId, Extent>> {
  const extents = new Map<ColumnId, Extent>();
  // One after the other: two statements in flight would race one cancel on the transaction.
  for (const column of columns) {
    const row = single(
      await abortable(
        sql<({ min: number; max: number } | { min: null; max: null })[]>`
          SELECT min(value) AS min, max(value) AS max
          FROM data
          WHERE column_id = ${column}
            ${tagSetIds === null ? sql`` : sql`AND tag_set_id = ANY(${tagSetIds}::int8[])`}
            AND time >= ${range.from} AND time < ${range.to}
        `,
        signal,
      ),
    );
    if (row.min !== null) extents.set(column, { min: row.min, max: row.max });
  }
  return extents;
}
