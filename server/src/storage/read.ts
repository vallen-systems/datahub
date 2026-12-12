import { aggregateUnit, resolveAggregateFn, type AggregateFn } from "#aggregation.ts";
import { UnavailableError } from "#errors.ts";
import type {
  Column,
  ColumnName,
  DatabaseName,
  EpochMicroseconds,
  Microseconds,
  TableName,
  TagSet,
} from "#types.ts";
import { isTransientError, type Sql, type SqlClient } from "./client.ts";
import type { Aggregation, TimeRange } from "./query/types.ts";
import { requireColumn, requireTable, type ResolvedTable } from "./tables.ts";
import { epochMicrosExpr, timeBucketExpr } from "./time.ts";
import type { ColumnId, TagSetId } from "./types.ts";

/** Points per cursor batch. */
export const BATCH_POINTS = 50_000;

type ReadTarget = { database: DatabaseName; table: TableName; range: TimeRange };

type RawRead = ReadTarget & {
  /** Field names in output order; absent: every field. */
  select?: ColumnName[];
  interval?: undefined;
};

type AggregatedRead = ReadTarget & {
  /** In output order. */
  select: Aggregation[];
  /** Bucket width, from `TIME_ORIGIN`. */
  interval: Microseconds;
};

export type ReadQuery = RawRead | AggregatedRead;

/** Time µs, then one value per `columns` entry: column `i` is at index `i + 1`. */
export type ReadRow = [EpochMicroseconds, ...(string | number | null)[]];

export type ReadResult = {
  /** Tags, then fields; the time column is implicit. */
  columns: Column[];
  /**
   * Single use. Holds a connection until drained, failed or `return()`ed: time out an idle consumer.
   * The next batch is fetched while rows stream, so a `return()` waits for the batch in flight.
   */
  rows: AsyncIterableIterator<ReadRow> & Required<Pick<AsyncIterator<ReadRow>, "return">>;
};

type Point = [EpochMicroseconds, TagSetId, ColumnId, ...(number | null)[]];

/** Per column, the `[value index, row index]` pairs its points fill. */
type Slots = Map<ColumnId, [number, number][]>;

// Keep in sync with `aggFnExpr` in query/render.ts. No FILTER: without a join, `value` is never null.
const SQL_FNS: Record<AggregateFn, string> = {
  count: "count(value)::float8",
  min: "min(value)",
  max: "max(value)",
  sum: "sum(value)",
  avg: "avg(value)",
  var: "variance(value)",
  stddev: "stddev(value)",
  first: "first(value, time)",
  last: "last(value, time)",
};

async function rawScan(sql: Sql, table: ResolvedTable, query: RawRead, offset: number) {
  const fields =
    query.select?.map((name) => requireColumn(table, query.table, name, "field")) ??
    [...table.columns.values()].filter(({ column }) => column.kind === "field");
  const slots: Slots = new Map(fields.map((f, i) => [f.columnId, [[0, offset + i]]]));
  const points = sql`
    SELECT ${sql.unsafe(epochMicrosExpr("time"))}, tag_set_id, column_id, value
    FROM data
    WHERE column_id = ANY(${fields.map((f) => f.columnId)}::int8[])
      AND time >= ${query.range.from} AND time < ${query.range.to}
    ORDER BY time
  `.values();
  const columns = fields.map(({ column }) => column);
  return { columns, slots, points, empty: columns.map(() => null) };
}

async function aggregatedScan(
  sql: Sql,
  table: ResolvedTable,
  query: AggregatedRead,
  offset: number,
) {
  const sqlFns: AggregateFn[] = [];
  const slots: Slots = new Map();
  const columns = query.select.map(({ fn, column: name }, i): Column => {
    const { column, columnId } = requireColumn(table, query.table, name, "field");
    const sqlFn = resolveAggregateFn(fn, column.preAggregateFn);
    let fnIndex = sqlFns.indexOf(sqlFn);
    if (fnIndex < 0) fnIndex = sqlFns.push(sqlFn) - 1;
    slots.set(columnId, [...(slots.get(columnId) ?? []), [fnIndex, offset + i]]);
    return {
      kind: "field",
      name: `${fn}(${name})` as ColumnName,
      type: fn === "count" ? "int64" : "float64",
      unit: aggregateUnit(fn, column.unit),
    };
  });
  // Hashagg off: grouping per chunk, then merging, keeps temp files small where a hash table over
  // many intervals spills. No inner ORDER BY: it forces one sort of every raw point.
  await sql`SET LOCAL enable_hashagg = off`;
  const bucket = timeBucketExpr(query.interval);
  const points = sql`
    SELECT
      ${sql.unsafe(epochMicrosExpr(bucket))}, tag_set_id, column_id,
      ${sql.unsafe(sqlFns.map((fn) => SQL_FNS[fn]).join(", "))}
    FROM data
    WHERE column_id = ANY(${[...slots.keys()]}::int8[])
      AND time >= ${query.range.from} AND time < ${query.range.to}
    GROUP BY ${sql.unsafe(bucket)}, tag_set_id, column_id
    ORDER BY ${sql.unsafe(bucket)}, tag_set_id, column_id
  `.values();
  const empty = query.select.map(({ fn }) => (fn === "count" ? 0 : null));
  return { columns, slots, points, empty };
}

/** Asks `source` for its next item before yielding the current one, so the two overlap. */
async function* prefetched<T>(source: AsyncIterable<T>): AsyncGenerator<T> {
  const it = source[Symbol.asyncIterator]();
  let pending = it.next();
  try {
    for (;;) {
      const result = await pending;
      if (result.done) return;
      pending = it.next();
      // Surfaces at the next await; until then the consumer is busy with `result`.
      pending.catch(() => {});
      yield result.value;
    }
  } finally {
    // Settled already when the source ended or failed; otherwise wait out the item in flight.
    await pending.catch(() => {});
    await it.return?.();
  }
}

/**
 * One row per time, or bucket start with `interval`, and tag set, ordered by both. Tags are
 * strings, fields float8, `null` where absent (`count` 0). REPEATABLE READ, so a delete between
 * the tag set and data reads leaves no id unmatched.
 * Resolves once the catalog is read; later errors reject `rows.next()`.
 */
export async function read(sql: SqlClient, query: ReadQuery): Promise<ReadResult> {
  const conn = await sql.reserve();
  // A failed ROLLBACK must not hide the error that led here.
  const release = async () => {
    await conn`ROLLBACK`.catch(() => {});
    conn.release();
  };
  try {
    await conn`BEGIN ISOLATION LEVEL REPEATABLE READ`;
    const table = await requireTable(conn, query.database, query.table);
    const tags = [...table.columns.values()].filter(({ column }) => column.kind === "tag");
    const offset = tags.length + 1;
    const scan =
      query.interval !== undefined
        ? await aggregatedScan(conn, table, query, offset)
        : await rawScan(conn, table, query, offset);

    const tagSets = await conn<{ id: TagSetId; tags: TagSet }[]>`
      SELECT id, tags FROM tag_sets WHERE table_id = ${table.tableId}
    `;
    const tagValues = new Map(
      tagSets.map((set) => [set.id, tags.map(({ column }) => set.tags[column.name] ?? null)]),
    );

    /** Released by the generator's finally, or by return() before the first next(). */
    let finished: Promise<void> | undefined;
    const finish = () => (finished ??= release());

    const rowsOf = (async function* () {
      try {
        // One time's rows. Sorted here for stable output: in SQL it defeats the columnstore merge.
        const rows = new Map<TagSetId, ReadRow>();
        let rowsTime: EpochMicroseconds | undefined;
        const sorted = () => [...rows.keys()].sort((a, b) => a - b).map((id) => rows.get(id)!);
        for await (const batch of prefetched(scan.points.cursor(BATCH_POINTS))) {
          for (const point of batch as Point[]) {
            const [time, tagSetId, columnId, ...values] = point;
            if (time !== rowsTime) {
              yield* sorted();
              rows.clear();
              rowsTime = time;
            }
            let row = rows.get(tagSetId);
            if (!row) {
              rows.set(tagSetId, (row = [time, ...tagValues.get(tagSetId)!, ...scan.empty]));
            }
            for (const [valueIndex, slot] of scan.slots.get(columnId)!) {
              row[slot] = values[valueIndex]!;
            }
          }
        }
        yield* sorted();
      } catch (err) {
        throw isTransientError(err) ? new UnavailableError({ cause: err }) : err;
      } finally {
        await finish();
      }
    })();

    return {
      columns: [...tags.map(({ column }) => column), ...scan.columns],
      rows: {
        next: () => rowsOf.next(),
        return: async () => {
          // No CancelRequest: it can land on a later query, or wedge a cursor not yet sent.
          await rowsOf.return();
          await finish();
          return { done: true, value: undefined };
        },
        [Symbol.asyncIterator]() {
          return this;
        },
      },
    };
  } catch (err) {
    await release();
    throw err;
  }
}
