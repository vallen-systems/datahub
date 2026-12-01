import { UnavailableError, UnknownDatabaseError, UnknownTableError } from "#errors.ts";
import type {
  Column,
  ColumnName,
  DatabaseName,
  EpochMicroseconds,
  TableName,
  TagSet,
} from "#types.ts";
import { isTransientError, type SqlClient } from "./client.ts";
import type { TimeRange } from "./query/types.ts";
import { requireColumn, resolveTables } from "./tables.ts";
import type { ColumnId, TagSetId } from "./types.ts";

/** Points per cursor batch. */
export const BATCH_POINTS = 50_000;

export type ReadQuery = {
  database: DatabaseName;
  table: TableName;
  range: TimeRange;
  /** Field names in output order; absent: every field. */
  select?: ColumnName[];
};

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

type Point = [EpochMicroseconds, TagSetId, ColumnId, number];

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
 * One row per time and tag set, ordered by both. Tags are strings, fields float8, `null` where
 * absent. REPEATABLE READ, so a delete between the tag set and data reads leaves no id unmatched.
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
    const table = (await resolveTables(conn, query.database, [query.table])).get(query.table);
    if (!table) {
      const [db] = await conn`SELECT FROM databases WHERE name = ${query.database}`;
      throw db ? new UnknownTableError(query.table) : new UnknownDatabaseError(query.database);
    }
    const all = [...table.columns.values()];
    const tags = all.filter(({ column }) => column.kind === "tag");
    const fields =
      query.select?.map((name) => requireColumn(table, query.table, name, "field")) ??
      all.filter(({ column }) => column.kind === "field");

    const tagSets = await conn<{ id: TagSetId; tags: TagSet }[]>`
      SELECT id, tags FROM tag_sets WHERE table_id = ${table.tableId}
    `;
    const tagValues = new Map(
      tagSets.map((set) => [set.id, tags.map(({ column }) => set.tags[column.name] ?? null)]),
    );
    const noFields = fields.map(() => null);
    const slots = new Map(fields.map((f, i) => [f.columnId, tags.length + 1 + i]));
    // Cast via int8: a direct numeric-to-float8 cast is slower.
    const points = conn`
      SELECT (EXTRACT(EPOCH FROM time) * 1000000)::int8::float8, tag_set_id, column_id, value
      FROM data
      WHERE column_id = ANY(${fields.map((f) => f.columnId)}::int8[])
        AND time >= ${query.range.from} AND time < ${query.range.to}
      ORDER BY time
    `.values();

    /** Released by the generator's finally, or by return() before the first next(). */
    let finished: Promise<void> | undefined;
    const finish = () => (finished ??= release());

    const rowsOf = (async function* () {
      try {
        // One time's rows. Sorted here for stable output: in SQL it defeats the columnstore merge.
        const rows = new Map<TagSetId, ReadRow>();
        let rowsTime: EpochMicroseconds | undefined;
        const sorted = () => [...rows.keys()].sort((a, b) => a - b).map((id) => rows.get(id)!);
        for await (const batch of prefetched(points.cursor(BATCH_POINTS))) {
          for (const [time, tagSetId, columnId, value] of batch as Point[]) {
            if (time !== rowsTime) {
              yield* sorted();
              rows.clear();
              rowsTime = time;
            }
            let row = rows.get(tagSetId);
            if (!row) rows.set(tagSetId, (row = [time, ...tagValues.get(tagSetId)!, ...noFields]));
            row[slots.get(columnId)!] = value;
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
      columns: [...tags, ...fields].map(({ column }) => column),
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
