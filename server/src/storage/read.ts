import assert from "node:assert/strict";
import { aggregateType, aggregateUnit, resolveAggregateFn } from "#aggregation.ts";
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
import { aggregateExpr, epochMicrosExpr, timeBucketExpr } from "./sql.ts";
import { requireColumn, requireTable, type ResolvedTable } from "./tables.ts";
import type { ColumnId, TagSetId } from "./types.ts";

/** Points, or aggregated rows, per cursor batch. */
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
  /** Interval width, from `TIME_ORIGIN`. */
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

/** Time µs and tag set, then one value per selected field. */
type ScanRow = [EpochMicroseconds, TagSetId, ...(number | null)[]];

/** One data row, before pivoting. */
type Point = [EpochMicroseconds, TagSetId, ColumnId, number];

type Scan = { columns: Column[]; rows: AsyncGenerator<ScanRow> };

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

/** Joins each time's points into one row per tag set; `valueIndex` gives each column's index. */
async function* pivoted(
  points: AsyncIterable<Point[]>,
  fieldCount: number,
  valueIndex: Map<ColumnId, number>,
): AsyncGenerator<ScanRow> {
  // One time's rows. Sorted here for stable output: in SQL it defeats the columnstore merge.
  const rows = new Map<TagSetId, ScanRow>();
  let rowsTime: EpochMicroseconds | undefined;
  function* flush() {
    for (const id of [...rows.keys()].sort((a, b) => a - b)) yield rows.get(id)!;
    rows.clear();
  }
  for await (const batch of points) {
    for (const [time, tagSetId, columnId, value] of batch) {
      if (time !== rowsTime) {
        yield* flush();
        rowsTime = time;
      }
      let row = rows.get(tagSetId);
      if (!row) rows.set(tagSetId, (row = [time, tagSetId, ...Array<null>(fieldCount).fill(null)]));
      row[valueIndex.get(columnId)!] = value;
    }
  }
  yield* flush();
}

async function rawScan(sql: Sql, table: ResolvedTable, query: RawRead): Promise<Scan> {
  const fields =
    query.select?.map((name) => requireColumn(table, query.table, name, "field")) ??
    [...table.columns.values()].filter(({ column }) => column.kind === "field");
  const valueIndex = new Map(fields.map((f, i) => [f.columnId, 2 + i]));
  const points = sql`
    SELECT ${sql.unsafe(epochMicrosExpr("time"))}, tag_set_id, column_id, value
    FROM data
    WHERE column_id = ANY(${[...valueIndex.keys()]}::int8[])
      AND time >= ${query.range.from} AND time < ${query.range.to}
    ORDER BY time
  `.values();

  const rows = pivoted(
    prefetched(points.cursor(BATCH_POINTS)) as AsyncIterable<Point[]>,
    fields.length,
    valueIndex,
  );
  return { columns: fields.map(({ column }) => column), rows };
}

async function aggregatedScan(
  sql: Sql,
  table: ResolvedTable,
  query: AggregatedRead,
): Promise<Scan> {
  const selected = query.select.map(({ fn, column: name }) => {
    const { column, columnId } = requireColumn(table, query.table, name, "field");
    // Interpolated: an integer cannot inject.
    assert(Number.isSafeInteger(columnId), `Invalid column id: ${columnId}`);
    const expr = aggregateExpr(
      resolveAggregateFn(fn, column.preAggregateFn),
      "value",
      `column_id = ${columnId}`,
    );
    const output: Column = {
      kind: "field",
      name: `${fn}(${name})` as ColumnName,
      type: aggregateType(fn, column.type),
      unit: aggregateUnit(fn, column.unit),
    };
    // A pre-aggregated count sums, which is null over no points.
    return { columnId, expr: fn === "count" ? `coalesce(${expr}, 0)` : expr, output };
  });
  // Hashagg off: grouping per chunk, then merging, keeps temp files small where a hash table over
  // many intervals spills.
  await sql`SET LOCAL enable_hashagg = off`;
  const bucket = timeBucketExpr(query.interval);
  const groups = sql`
    SELECT
      ${sql.unsafe(epochMicrosExpr(bucket))}, tag_set_id,
      ${sql.unsafe(selected.map((s) => s.expr).join(", "))}
    FROM data
    WHERE column_id = ANY(${selected.map((s) => s.columnId)}::int8[])
      AND time >= ${query.range.from} AND time < ${query.range.to}
    GROUP BY ${sql.unsafe(bucket)}, tag_set_id
    ORDER BY ${sql.unsafe(bucket)}, tag_set_id
  `.values();

  const rows = (async function* () {
    for await (const batch of prefetched(groups.cursor(BATCH_POINTS))) yield* batch as ScanRow[];
  })();
  return { columns: selected.map((s) => s.output), rows };
}

/**
 * One row per time, or interval start with `interval`, and tag set, ordered by both. Tags are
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
    const scan =
      query.interval !== undefined
        ? await aggregatedScan(conn, table, query)
        : await rawScan(conn, table, query);

    const tagSets = await conn<{ id: TagSetId; tags: TagSet }[]>`
      SELECT id, tags FROM tag_sets WHERE table_id = ${table.tableId}
    `;
    const tagValues = new Map(
      tagSets.map((set) => [set.id, tags.map(({ column }) => set.tags[column.name] ?? null)]),
    );

    /** Released by the generator's finally, or by return() before the first next(). */
    let finished: Promise<void> | undefined;
    const finish = () => (finished ??= release());

    const tagged = (async function* () {
      try {
        for await (const [time, tagSetId, ...values] of scan.rows) {
          yield [time, ...tagValues.get(tagSetId)!, ...values] as ReadRow;
        }
      } catch (err) {
        throw isTransientError(err) ? new UnavailableError({ cause: err }) : err;
      } finally {
        await finish();
      }
    })();

    return {
      columns: [...tags.map(({ column }) => column), ...scan.columns],
      rows: {
        next: () => tagged.next(),
        return: async () => {
          // No CancelRequest: it can land on a later query, or wedge a cursor not yet sent.
          await tagged.return();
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
