import postgres from "postgres";
import { expect } from "vitest";
import { generateToken, type TokenName } from "#auth.ts";
import { DuplicateDatabaseError, UnknownDatabaseError, UnknownTableError } from "#errors.ts";
import { columnFrom } from "#test-utils.ts";
import type { AttributeName, DatabaseName, DatabaseSelection, Table, TableName } from "#types.ts";
import { createSqlClient, type Sql, type SqlClient } from "./client.ts";
import {
  createDatabase,
  deleteData,
  deleteDatabase,
  deleteTable,
  listDatabases,
  lockDatabase,
  resetDatabase,
  type LockMode,
} from "./databases.ts";
import { readSchema } from "./tables.ts";
import {
  batchOf,
  compressChunks,
  countPoints,
  createTable,
  fetchAllPages,
  test,
  untilBlocked,
  writeData,
} from "./test-utils/index.ts";
import { createToken, listTokens, resolveToken } from "./tokens.ts";
import type { Schema } from "./types.ts";
import { write } from "./write.ts";

const SENSORS = "sensors" as TableName;
const TEMP1 = "TEMP1" as AttributeName;

/** Names only; `limit: 2`, so a few databases span pages. */
const listNames = async (sql: Sql, names: DatabaseSelection = "*") =>
  (await fetchAllPages((cursor) => listDatabases(sql, names, { limit: 2, cursor }))).map(
    (d) => d.name,
  );

test.for<[string, string[] | "*", string[]]>([
  ["only the named ones", ["d", "a", "unknown", "c"], ["a", "c", "d"]],
  ["none for no names", [], []],
])("lists %s", async ([, selection, expected], { sql }) => {
  for (const name of ["a", "b", "c", "d"]) await createDatabase(sql, name as DatabaseName);
  expect(await listNames(sql, selection as DatabaseSelection)).toEqual(expected);
});

test("databases list in byte order", async ({ sql, database }) => {
  for (const name of ["a_b", "B", "a-b"]) await createDatabase(sql, name as DatabaseName);
  expect(await listNames(sql)).toEqual(["B", "a-b", "a_b", database]);
});

test("create returns the row Postgres minted", async ({ sql }) => {
  const created = await createDatabase(sql, "minted" as DatabaseName);
  expect(created.name).toBe("minted");
  expect(Math.abs(created.createdAt.until(Temporal.Now.instant()).total("seconds"))).toBeLessThan(
    5,
  );
});

test("a second database of the same name is rejected", async ({ sql, database }) => {
  await expect(createDatabase(sql, database)).rejects.toThrow(DuplicateDatabaseError);
});

test("deleted database absent from list", async ({ sql }) => {
  const { name } = await createDatabase(sql, "to-delete" as DatabaseName);
  await deleteDatabase(sql, name);
  expect(await listNames(sql)).toEqual([]);
  await expect(deleteDatabase(sql, name)).rejects.toThrow(UnknownDatabaseError);
});

// Each locks before it checks that anything exists.
test("every locking operation gives up behind a held delete lock", async ({ sql, database }) => {
  await sql.begin(async (tx) => {
    await lockDatabase(tx, database, "delete");
    const settled = await Promise.allSettled([
      write(sql, database, () => ({})),
      deleteData(sql, database),
      deleteTable(sql, database, SENSORS),
      resetDatabase(sql, database),
      deleteDatabase(sql, database),
    ]);
    expect(settled).toMatchObject(
      Array.from({ length: 5 }, () => ({ status: "rejected", reason: { code: "55P03" } })),
    );
  });
});

test("delete strips the name from tokens and keeps them", async ({ sql, database }) => {
  const other = (await createDatabase(sql, "other" as DatabaseName)).name;
  const several = generateToken({
    databases: [database, other],
    name: "several" as TokenName,
    permissions: ["database:write"],
  });
  const all = generateToken({
    databases: "*",
    name: "all" as TokenName,
    permissions: ["database:read"],
  });
  await createToken(sql, several);
  await createToken(sql, all);

  await deleteDatabase(sql, other);

  expect((await resolveToken(sql, several.hash))!.databases).toEqual([database]);
  expect((await resolveToken(sql, all.hash))!.databases).toBe("*");

  // A recreated namesake is a new database: the token doesn't reach it.
  await createDatabase(sql, other);
  expect((await resolveToken(sql, several.hash))!.databases).toEqual([database]);
});

// A recreated name must not hand the token back: the delete waits for the mint, then strips it.
test("a delete racing a mint waits and strips the name", async ({ sql, database }) => {
  const minted = generateToken({
    databases: [database],
    name: "racing" as TokenName,
    permissions: ["database:reset"],
  });
  let minting!: Promise<unknown>;
  let deleting!: Promise<void>;
  await sql.begin(async (tx) => {
    // Stalls the mint at its INSERT, past the database lock.
    await tx`LOCK TABLE tokens IN SHARE MODE`;
    minting = createToken(sql, minted);
    await untilBlocked(sql);
    deleting = deleteDatabase(sql, database);
    await untilBlocked(sql, 2);
  });
  await minting;
  await deleting;
  expect((await resolveToken(sql, minted.hash))!.databases).toEqual([]);
});

test("reset clears tables and attributes", async ({ sql, database }) => {
  const created = generateToken({
    databases: [database],
    name: "reset-key" as TokenName,
    permissions: ["database:write"],
  });
  await createToken(sql, created);
  await createTable(sql, database, { name: SENSORS, columns: [columnFrom(TEMP1)] });

  await resetDatabase(sql, database);

  expect(await readSchema(sql, database)).toEqual({ tables: [], attributes: [] });
  // database and tokens survive
  expect(await listNames(sql)).toEqual([database]);
  expect((await listTokens(sql, { limit: 100 })).items.map((k) => k.name)).toEqual([
    created.token.name,
  ]);
});

const TS1 = Temporal.Instant.from("2020-01-01T12:00:00Z");
const TS2 = Temporal.Instant.from("2020-01-01T12:01:00Z");

const SENSORS_TABLE: Table = { name: SENSORS, columns: [columnFrom("A1"), columnFrom("A2")] };

test("delete removes rows but keeps setup", async ({ sql, database }) => {
  await createTable(sql, database, SENSORS_TABLE);
  const rows = batchOf(SENSORS, [TS1], { A1: [21.5], A2: [22.5] });
  await writeData(sql, database, rows);

  await deleteData(sql, database);

  expect(await writeData(sql, database, rows)).toBe(1);
  const { tables, attributes } = await readSchema(sql, database);
  expect(tables).not.toEqual([]);
  expect(attributes).not.toEqual([]);
});

test.for([
  { op: "delete", run: deleteData },
  { op: "reset", run: resetDatabase },
  { op: "deleteTable", run: (s: SqlClient, db: DatabaseName) => deleteTable(s, db, SENSORS) },
])("$op removes columnstore data", async ({ run }, { sql, database, postgresUrl }) => {
  await createTable(sql, database, SENSORS_TABLE);
  const time = Array.from({ length: 2500 }, (_, i) => i);
  await writeData(sql, database, batchOf(SENSORS, time, { A1: time, A2: time }));
  await compressChunks(sql);

  // Deleting all 5000 must decompress none: past 1000 the transaction aborts. The shipped ceiling
  // is 100k, too many rows to seed.
  await using limited = createSqlClient(postgresUrl, {
    max: 1,
    connection: { "timescaledb.max_tuples_decompressed_per_dml_transaction": "1000" },
  });
  expect(await limited`SHOW timescaledb.max_tuples_decompressed_per_dml_transaction`).toEqual([
    { "timescaledb.max_tuples_decompressed_per_dml_transaction": "1000" },
  ]);
  await run(limited, database);

  expect(await countPoints(sql)).toBe(0);
});

// Without the lock, the write would resolve the old tag set and land under it once it is gone.
test.for([
  { op: "delete", run: deleteData, outcome: new Map([[SENSORS, 1]]) },
  { op: "reset", run: resetDatabase, outcome: new Map() },
  {
    op: "deleteTable",
    run: (s: SqlClient, db: DatabaseName) => deleteTable(s, db, SENSORS),
    outcome: new Map(),
  },
])("a write racing a $op lands after it", async ({ run, outcome }, { sql, database }) => {
  await createTable(sql, database, SENSORS_TABLE);
  await writeData(sql, database, batchOf(SENSORS, [TS1], { A1: [1] }));

  // Like vJSON data: write only into a table the schema still holds.
  const batch = batchOf(SENSORS, [TS2], { A1: [2] });
  const prepare = (schema: Schema) => ({
    addRows: schema.tables.some((t) => t.name === SENSORS) ? [batch] : [],
  });
  let running!: Promise<void>;
  let writing!: Promise<unknown>;
  await sql.begin(async (tx) => {
    // Stalls the op at its DELETE FROM data, past the database lock.
    await tx`LOCK TABLE data IN SHARE MODE`;
    running = run(sql, database);
    await untilBlocked(sql);
    writing = write(sql, database, prepare).then((r) => r.addedRows);
    await untilBlocked(sql, 2);
  });

  await running;
  expect(await writing).toEqual(outcome);
  // Unscoped: an orphan has lost the rows that would tie it to a database.
  const [{ orphans }] = await sql<[{ orphans: number }]>`
    SELECT count(*)::int AS orphans FROM data d
    WHERE NOT EXISTS (SELECT 1 FROM tag_sets ts WHERE ts.id = d.tag_set_id)
  `;
  expect(orphans).toBe(0);
});

test("deleteTable removes one table and its data, keeping the attributes", async ({
  sql,
  database,
}) => {
  const other = "other" as TableName;
  await createTable(sql, database, SENSORS_TABLE);
  await createTable(sql, database, { name: other, columns: [columnFrom("A1")] });
  await writeData(sql, database, batchOf(SENSORS, [1], { A1: [1], A2: [2] }));
  await writeData(sql, database, batchOf(other, [1, 2, 3], { A1: [1, 2, 3] }));

  await deleteTable(sql, database, SENSORS);

  const { tables, attributes } = await readSchema(sql, database);
  expect(tables.map((t) => t.name)).toEqual([other]);
  expect(attributes.map((a) => a.name)).toEqual(["A1", "A2"]);
  expect(await countPoints(sql)).toBe(3);
  await expect(deleteTable(sql, database, SENSORS)).rejects.toThrow(UnknownTableError);
});

test.for([
  { op: "delete", run: deleteData, tables: 1 },
  { op: "reset", run: resetDatabase, tables: 0 },
])("$op is idempotent", async ({ run, tables }, { sql, database }) => {
  await createTable(sql, database, SENSORS_TABLE);
  await run(sql, database);
  await run(sql, database);
  expect((await readSchema(sql, database)).tables).toHaveLength(tables);
});

/** "waits" if `mode` can't take the lock within 50ms. An uncontended lock never waits. */
async function tryLock(sql: SqlClient, database: DatabaseName, mode: LockMode): Promise<string> {
  try {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL lock_timeout = '50ms'`;
      await lockDatabase(tx, database, mode);
    });
    return "locks";
  } catch (err) {
    if (err instanceof postgres.PostgresError && err.code === "55P03") return "waits";
    throw err;
  }
}

// Conflicts are symmetric, so each unordered pair once.
test.for([
  ["write", "write", "locks"],
  ["write", "schema", "locks"],
  ["write", "delete", "waits"],
  ["schema", "schema", "waits"],
  ["schema", "delete", "waits"],
  ["delete", "delete", "waits"],
] as const)("lock %s, then %s %s", async ([held, next, expected], { sql, database }) => {
  await sql.begin(async (tx) => {
    await lockDatabase(tx, database, held);
    expect(await tryLock(sql, database, next)).toBe(expected);
  });
});

test.for(["schema", "delete"] as const)(
  "a %s lock queued behind a database delete finds it gone",
  async (mode, { sql, database }) => {
    let racing!: Promise<unknown>;
    await sql.begin(async (tx) => {
      await lockDatabase(tx, database, "delete");
      racing = sql.begin((tx2) => lockDatabase(tx2, database, mode)).catch((e: unknown) => e);
      await untilBlocked(sql);
      await tx`DELETE FROM databases WHERE name = ${database}`;
    });
    expect(await racing).toEqual(new UnknownDatabaseError(database));
  },
);

// A write doesn't recheck, so it may act on a database re-created under the same name.
test("a write lock queued behind a database delete holds off its namesake's deletes", async ({
  sql,
  database,
}) => {
  let racing!: Promise<string>;
  await sql.begin(async (tx) => {
    await lockDatabase(tx, database, "delete");
    racing = sql.begin(async (tx2) => {
      await lockDatabase(tx2, database, "write");
      return tryLock(sql, database, "delete");
    });
    await untilBlocked(sql);
    await tx`DELETE FROM databases WHERE name = ${database}`;
    await tx`INSERT INTO databases (name) VALUES (${database})`;
  });
  expect(await racing).toBe("waits");
});
