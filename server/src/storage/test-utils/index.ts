import assert from "node:assert/strict";
import { test as base, inject, vi } from "vitest";
import type {
  ColumnName,
  DatabaseName,
  EpochMicroseconds,
  Table,
  TableName,
  TagSet,
} from "#types.ts";
import { toEpochMicroseconds } from "#utils.ts";
import { createSqlClient, type SqlClient } from "../client.ts";
import { createDatabase } from "../databases.ts";
import type { TimeRange } from "../query/types.ts";
import { read, type ReadRow } from "../read.ts";
import { write, type WriteBatch } from "../write.ts";
import { migrate } from "./postgres.ts";

/**
 * Empty every table. A backend the test left busy (an open transaction, an undrained read, a racer
 * still running) is ended first and fails this test, so the leak can't block later wipes. The pool
 * drops the dead connection and opens a fresh one. A racer the test never awaited then rejects
 * unhandled, which vitest reports against the run.
 */
async function wipe(sql: SqlClient): Promise<void> {
  const leaked = await sql<{ state: string; query: string }[]>`
    SELECT pg_terminate_backend(pid, 5000), state, query FROM pg_stat_activity
    WHERE backend_type = 'client backend' AND datname = current_database()
      AND pid <> pg_backend_pid() AND state <> 'idle'
  `;
  await sql.begin(async (tx) => {
    await tx`SET LOCAL lock_timeout = '5s'`;
    await tx`TRUNCATE data`; // no FKs; drops compressed chunks without decompressing
    // Cascades cover the rest. Tables first: columns.attribute_id is RESTRICT.
    await tx`DELETE FROM tables`;
    await tx`DELETE FROM databases`;
    await tx`DELETE FROM tokens`;
  });
  if (leaked.length > 0) {
    const busy = leaked.map((b) => `${b.state}: ${b.query}`).join("\n");
    throw new Error(`Test left ${leaked.length} backend(s) busy:\n${busy}`);
  }
}

/**
 * `test` extended with the worker's own migrated database. `sql` is the handle, and every test
 * that asks for it or for `database` leaves every table empty.
 *
 * Workers share one cluster: filter `pg_stat_activity` on `datname = current_database()`.
 *
 * `pool` only builds `sql` and skips the wipe; tests ask for `sql`.
 *
 * `postgresUrl` is the worker database's connection URI, for the rare test that needs a client of
 * its own. Such a client that writes must belong to a test that also asks for `sql`, and must be
 * ended before the test returns.
 */
export const test = base
  .extend("postgresUrl", { scope: "worker" }, async () => {
    const provided = inject("postgresUrl");
    assert(provided, "Project lacks storage/test-utils/global-setup.ts");
    const url = new URL(provided);
    // Pool IDs repeat (next project, watch reruns): drop any leftover.
    const name = `w_${process.env.VITEST_POOL_ID}`;
    const admin = createSqlClient(url.href, { max: 1 });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${name}`);
    await admin.end();
    url.pathname = `/${name}`;
    migrate(url.href);
    return url.href;
  })
  .extend("pool", { scope: "worker" }, async ({ postgresUrl }, { onCleanup }) => {
    const pool = createSqlClient(postgresUrl, {});
    onCleanup(async () => {
      await pool.end();
    });
    return pool;
  })
  .extend("sql", async ({ pool }, { onCleanup }) => {
    onCleanup(() => wipe(pool));
    return pool;
  })
  .extend("database", async ({ sql }) => (await createDatabase(sql, "test" as DatabaseName)).name);

/** Resolves once `waiting` backends wait on a lock: the racing calls are queued. */
export function untilBlocked(sql: SqlClient, waiting = 1): Promise<unknown> {
  return vi.waitUntil(
    async () =>
      (
        await sql`
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
        `
      ).length >= waiting,
    { timeout: 5_000, interval: 20 },
  );
}

/** `table`, plus any attribute its columns name that the database lacks yet (`float32`). */
export async function createTable(
  sql: SqlClient,
  database: DatabaseName,
  table: Table,
): Promise<void> {
  const named = new Set(table.columns.flatMap((c) => (c.attribute ? [c.attribute] : [])));
  await write(sql, database, (schema) => ({
    addAttributes: [...named]
      .filter((name) => !schema.attributes.some((a) => a.name === name))
      .map((name) => ({ name, type: "float32" as const })),
    addTables: [table],
  }));
}

/** One batch through `write`: its new rows. */
export async function writeData(
  sql: SqlClient,
  database: DatabaseName,
  batch: WriteBatch,
): Promise<number> {
  const { addedRows } = await write(sql, database, () => ({ addRows: [batch] }));
  return addedRows.get(batch.table)!;
}

export const ALL_TIME: TimeRange = {
  from: Temporal.Instant.from("1970-01-01T00:00:00Z"),
  to: Temporal.Instant.from("2100-01-01T00:00:00Z"),
};

/** Every row of `table`, through `read`. */
export async function readRows(
  sql: SqlClient,
  database: DatabaseName,
  table: TableName,
): Promise<ReadRow[]> {
  return Array.fromAsync((await read(sql, { database, table, range: ALL_TIME })).rows);
}

/** A batch for `write`, numeric times in epoch µs; tagless unless `tags` says otherwise. */
export function batchOf(
  table: string,
  time: (Temporal.Instant | number)[],
  fields: Record<string, (number | null)[]>,
  tags?: TagSet[],
): WriteBatch {
  return {
    table: table as TableName,
    time: time.map((t) =>
      typeof t === "number" ? (t as EpochMicroseconds) : toEpochMicroseconds(t),
    ),
    ...(tags && { tags }),
    fields: new Map(Object.entries(fields) as [ColumnName, (number | null)[]][]),
  };
}

/** Points across every database. */
export async function countPoints(sql: SqlClient): Promise<number> {
  const [{ n }] = await sql<[{ n: number }]>`SELECT count(*)::int AS n FROM data`;
  return n;
}

/**
 * Move every chunk into the columnstore; the policy only fires a day after a chunk closes. Asserts
 * there is one, so a test relying on compressed data can't pass vacuously.
 */
export async function compressChunks(sql: SqlClient): Promise<void> {
  const chunks = await sql`SELECT compress_chunk(c, true) FROM show_chunks('data') c`;
  assert(chunks.length > 0, "No chunk to compress");
}

/** One table's tag sets, in minting order: none until a write, one per miss a batch added. */
export async function tagSetsOf(
  sql: SqlClient,
  database: DatabaseName,
  table: TableName,
): Promise<TagSet[]> {
  const rows = await sql<{ tags: TagSet }[]>`
    SELECT ts.tags FROM tag_sets ts
    JOIN tables t ON t.id = ts.table_id JOIN databases d ON d.id = t.database_id
    WHERE d.name = ${database} AND t.name = ${table} ORDER BY ts.id
  `;
  return rows.map((row) => row.tags);
}
