import { DuplicateDatabaseError, UnknownDatabaseError, UnknownTableError } from "#errors.ts";
import type {
  Database,
  DatabaseName,
  DatabaseSelection,
  ListOptions,
  Page,
  TableName,
} from "#types.ts";
import {
  isUniqueViolation,
  single,
  type Sql,
  type SqlClient,
  type TransactionSql,
} from "./client.ts";
import { keyset, toPage } from "./cursor.ts";
import type { ColumnId } from "./types.ts";

/** The row id behind a name, as a scalar subquery: NULL, matching nothing, for an unknown name. */
export function databaseId(sql: Sql, name: DatabaseName) {
  return sql`(SELECT id FROM databases WHERE name = ${name})`;
}

export async function requireDatabase(sql: Sql, name: DatabaseName): Promise<void> {
  const [db] = await sql`SELECT FROM databases WHERE name = ${name}`;
  if (!db) throw new UnknownDatabaseError(name);
}

export async function listDatabases(
  sql: Sql,
  names: DatabaseSelection,
  options: ListOptions,
): Promise<Page<Database>> {
  const { after, limit } = keyset(sql, sql`name`, options);
  const rows = await sql<Database[]>`
    SELECT name, created_at AS "createdAt"
    FROM databases
    WHERE ${after}
    ${names === "*" ? sql`` : sql`AND name = ANY (${names}::text[])`}
    ORDER BY name
    ${limit}
  `;
  return toPage(rows, options.limit, (database) => database.name);
}

export async function createDatabase(sql: Sql, name: DatabaseName): Promise<Database> {
  try {
    return single(
      await sql<Database[]>`
        INSERT INTO databases (name) VALUES (${name})
        RETURNING name, created_at AS "createdAt"
      `,
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw new DuplicateDatabaseError(name);
    throw err;
  }
}

export type LockMode = "write" | "schema" | "delete";

/**
 * Take it first in the transaction, before any insert. Never take `delete` after a shared mode:
 * two such upgrades deadlock.
 * - `write`: shared, so uploads run side by side.
 * - `schema`: shared, plus the database row, so schema writers take turns.
 * - `delete`: exclusive, so no point lands under a tag set or table it removes (`data` has no FKs).
 *
 * Advisory, as a queued row lock lets new `FOR KEY SHARE` lockers pass and would starve deletes.
 * Keyed on the name, so a database re-created while this waits is still covered. The row lock is
 * `NO KEY` so FK checks and a mint's `FOR KEY SHARE` pass it, and comes second, as the other order
 * deadlocks with a delete. Under read committed, `schema` and `delete` recheck the row after waiting and
 * throw `UnknownDatabaseError` if it is gone; `write` does not, and may go on to a namesake.
 */
export async function lockDatabase(
  tx: TransactionSql,
  database: DatabaseName,
  mode: LockMode,
): Promise<void> {
  const key = tx`hashtextextended(${database}, 0)`;
  const lock =
    mode === "delete"
      ? tx`pg_advisory_xact_lock(${key})`
      : tx`pg_advisory_xact_lock_shared(${key})`;
  const rows = await tx`
    SELECT ${lock} FROM databases WHERE name = ${database}
    ${mode === "write" ? tx`` : tx`FOR NO KEY UPDATE`}
  `;
  if (rows.length === 0) throw new UnknownDatabaseError(database);
}

/**
 * Bound ids, not a subquery, so the columnstore drops whole batches instead of decompressing.
 * Generic plans need TimescaleDB 2.29+: https://github.com/timescale/timescaledb/issues/9916
 */
async function deletePoints(
  tx: TransactionSql,
  database: DatabaseName,
  table?: TableName,
): Promise<void> {
  const columns = await tx<{ id: ColumnId }[]>`
    SELECT c.id FROM columns c JOIN tables t ON t.id = c.table_id
    WHERE t.database_id = ${databaseId(tx, database)}
    ${table === undefined ? tx`` : tx`AND t.name = ${table}`}
  `;
  if (columns.length === 0) return;
  await tx`DELETE FROM data WHERE column_id = ANY(${columns.map((row) => row.id)}::int8[])`;
}

/**
 * Tables first: `columns.attribute_id` is RESTRICT, so attributes go once no column points at them.
 * Left to the FK cascade, the order is FK creation order, which a dump reorders.
 */
async function deleteContents(tx: TransactionSql, database: DatabaseName): Promise<void> {
  await lockDatabase(tx, database, "delete");
  await deletePoints(tx, database);
  await tx`DELETE FROM tables WHERE database_id = ${databaseId(tx, database)}`;
  await tx`DELETE FROM attributes WHERE database_id = ${databaseId(tx, database)}`;
}

/** Tables and columns are setup, not data; uploads re-create the sets. */
export async function deleteData(sql: SqlClient, database: DatabaseName): Promise<void> {
  await sql.begin(async (tx) => {
    await lockDatabase(tx, database, "delete");
    await deletePoints(tx, database);
    await tx`
      DELETE FROM tag_sets
      WHERE table_id IN (SELECT id FROM tables WHERE database_id = ${databaseId(tx, database)})
    `;
  });
}

/** Cascades to its columns and tag sets; attributes stay. */
export async function deleteTable(
  sql: SqlClient,
  database: DatabaseName,
  table: TableName,
): Promise<void> {
  await sql.begin(async (tx) => {
    await lockDatabase(tx, database, "delete");
    await deletePoints(tx, database, table);
    const rows = await tx`
      DELETE FROM tables WHERE database_id = ${databaseId(tx, database)} AND name = ${table}
      RETURNING id
    `;
    if (rows.length === 0) throw new UnknownTableError(table);
  });
}

export async function resetDatabase(sql: SqlClient, database: DatabaseName): Promise<void> {
  await sql.begin((tx) => deleteContents(tx, database));
}

export async function deleteDatabase(sql: SqlClient, database: DatabaseName): Promise<void> {
  await sql.begin(async (tx) => {
    await deleteContents(tx, database);
    await tx`DELETE FROM databases WHERE name = ${database}`;
  });
}
