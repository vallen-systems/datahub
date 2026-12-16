import assert from "node:assert/strict";
import { aggregateType, aggregateUnit, resolveAggregateFn } from "#aggregation.ts";
import { QueryTimeoutError, UnavailableError } from "#errors.ts";
import type {
  Column,
  ColumnName,
  DatabaseName,
  EpochMicroseconds,
  Microseconds,
  Milliseconds,
  TableName,
  TagSet,
} from "#types.ts";
import {
  isStatementTimeout,
  isTransientError,
  openTransaction,
  type Sql,
  type SqlClient,
} from "./client.ts";
import type { Aggregation, TimeRange } from "./query/types.ts";
import { aggregateExpr, epochMicrosExpr, timeBucketExpr } from "./sql.ts";
import { requireColumn, requireTable, type ResolvedTable } from "./tables.ts";
import type { ColumnId, TagSetId } from "./types.ts";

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

export type ReadResult<Rows = ReadableStream<ReadRow[]>> = {
  /** Tags, then fields; the time column is implicit. */
  columns: Column[];
  /** Batches, none empty. A stream holds a connection until drained, failed or cancelled. */
  rows: Rows;
};

/** Points, or aggregated rows, per cursor batch. */
export const BATCH_POINTS = 50_000;

/** Time µs and tag set, then one value per selected field. */
type ScanRow = [EpochMicroseconds, TagSetId, ...(number | null)[]];

/** One data row, before pivoting. */
type Point = [EpochMicroseconds, TagSetId, ColumnId, number];

/**
 * Joins each time's points into one row per tag set; `valueIndex` gives each column's index.
 * A batch's last time may go on in the next, so its rows wait for that.
 */
async function* pivoted(
  points: AsyncIterable<Point[]>,
  fieldCount: number,
  valueIndex: Map<ColumnId, number>,
): AsyncGenerator<ScanRow[]> {
  // One time's rows. Sorted here for stable output: in SQL it defeats the columnstore merge.
  const rows = new Map<TagSetId, ScanRow>();
  let rowsTime: EpochMicroseconds | undefined;
  let ready: ScanRow[] = [];
  const flush = () => {
    for (const id of [...rows.keys()].sort((a, b) => a - b)) ready.push(rows.get(id)!);
    rows.clear();
  };
  for await (const batch of points) {
    for (const [time, tagSetId, columnId, value] of batch) {
      if (time !== rowsTime) {
        flush();
        rowsTime = time;
      }
      let row = rows.get(tagSetId);
      if (!row) rows.set(tagSetId, (row = [time, tagSetId, ...Array<null>(fieldCount).fill(null)]));
      row[valueIndex.get(columnId)!] = value;
    }
    if (ready.length > 0) yield ready;
    ready = [];
  }
  flush();
  if (ready.length > 0) yield ready;
}

/** Batched rows. */
type Scan = { columns: Column[]; rows: AsyncIterable<ScanRow[]> };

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
    points.cursor(BATCH_POINTS) as AsyncIterable<Point[]>,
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

  const rows = groups.cursor(BATCH_POINTS) as AsyncIterable<ScanRow[]>;
  return { columns: selected.map((s) => s.output), rows };
}

/**
 * One row per time (or interval start) and tag set, ordered by both. Tags are strings, fields
 * float8, `null` where absent (`count` 0). Needs REPEATABLE READ, so a concurrent delete can't
 * orphan a tag set id. Resolves once the catalog is read; batches follow the cursor fetches.
 * Single use.
 */
async function readBatches(
  sql: Sql,
  query: ReadQuery,
): Promise<ReadResult<AsyncGenerator<ReadRow[], void>>> {
  const table = await requireTable(sql, query.database, query.table);
  const tags = [...table.columns.values()].filter(({ column }) => column.kind === "tag");
  const scan =
    query.interval !== undefined
      ? await aggregatedScan(sql, table, query)
      : await rawScan(sql, table, query);

  const tagSets = await sql<{ id: TagSetId; tags: TagSet }[]>`
    SELECT id, tags FROM tag_sets WHERE table_id = ${table.tableId}
  `;
  const tagValues = new Map(
    tagSets.map((set) => [set.id, tags.map(({ column }) => set.tags[column.name] ?? null)]),
  );

  const rows = (async function* () {
    for await (const batch of scan.rows) {
      yield batch.map(([time, tagSetId, ...values]) => [
        time,
        ...tagValues.get(tagSetId)!,
        ...values,
      ]) as ReadRow[];
    }
  })();
  return { columns: [...tags.map(({ column }) => column), ...scan.columns], rows };
}

/**
 * `items` as a stream once the first arrives, so its failure rejects.
 * Cancel waits for `return()`.
 */
async function openStream<T>(items: AsyncIterator<T, unknown>): Promise<ReadableStream<T>> {
  const relay = (ctrl: ReadableStreamDefaultController<T>, result: IteratorResult<T, unknown>) =>
    result.done ? ctrl.close() : ctrl.enqueue(result.value);
  const first = await items.next();
  return new ReadableStream<T>(
    {
      start: (ctrl) => relay(ctrl, first),
      pull: async (ctrl) => relay(ctrl, await items.next()),
      cancel: async () => {
        await items.return?.();
      },
    },
    // One queued item: the next fetch overlaps encoding the current one.
    { highWaterMark: 1 },
  );
}

/** Nothing cancels a read once it holds its connection, so a 57014 is the statement timeout. */
function asReadError(err: unknown, timeout: Milliseconds): unknown {
  if (isStatementTimeout(err)) {
    return new QueryTimeoutError(timeout, { cause: err });
  }
  return isTransientError(err) ? new UnavailableError({ cause: err }) : err;
}

/**
 * Reads `query` as a stream of row batches.
 * Resolves once the first batch is in, so an early failure still rejects.
 *
 * - `timeout` caps each batch; nothing caps the whole read. A batch left unpulled past the
 *   connection's `idle_in_transaction_session_timeout` loses the read.
 * - `signal` withdraws a read still waiting for a connection.
 * - `probe` validates the query and resolves its columns, reading no rows.
 */
export async function read(
  sql: SqlClient,
  query: ReadQuery,
  {
    timeout,
    signal,
    probe = false,
  }: { timeout: Milliseconds; signal?: AbortSignal; probe?: boolean },
): Promise<ReadResult> {
  try {
    await using owned = new AsyncDisposableStack();
    const { tx } = owned.use(
      await openTransaction(sql, "isolation level repeatable read read only", signal),
    );
    // statement_timeout also bounds how long a cancel waits for the fetch in flight.
    await tx.unsafe(`SET LOCAL statement_timeout = ${timeout}`);
    const { columns, rows } = await readBatches(tx, query);
    // The cursor runs on its first fetch, so a probe never scans.
    if (probe) return { columns, rows: new ReadableStream({ start: (ctrl) => ctrl.close() }) };
    const transaction = owned.move();
    // Owns the transaction from its first `next()`, which `openStream` calls at once.
    const owning = (async function* () {
      try {
        yield* rows;
      } catch (err) {
        throw asReadError(err, timeout);
      } finally {
        await transaction[Symbol.asyncDispose]();
      }
    })();
    return { columns, rows: await openStream(owning) };
  } catch (err) {
    // A first-batch failure arrives mapped already; mapping is idempotent.
    throw asReadError(err, timeout);
  }
}
