import { expect } from "vitest";
import { ColumnKindError, UnknownDatabaseError, UnknownTableError } from "#errors.ts";
import { field, tag } from "#test-utils.ts";
import type { ColumnName, DatabaseName, TableName } from "#types.ts";
import { toEpochMicroseconds } from "#utils.ts";
import type { SqlClient } from "./client.ts";
import { BATCH_POINTS, read } from "./read.ts";
import { ALL_TIME, batchOf, createTable, readRows, test, writeData } from "./test-utils/index.ts";

const SENSORS = "sensors" as TableName;

/** Client backends other than this one in a transaction: one held open or a query running. */
function busyBackends(sql: SqlClient) {
  return sql`
    SELECT state, query FROM pg_stat_activity
    WHERE backend_type = 'client backend' AND datname = current_database()
      AND pid <> pg_backend_pid() AND xact_start IS NOT NULL
  `;
}

test("an unknown database or table is refused", async ({ sql, database }) => {
  await expect(readRows(sql, "nope" as DatabaseName, SENSORS)).rejects.toThrow(
    UnknownDatabaseError,
  );
  await expect(readRows(sql, database, SENSORS)).rejects.toThrow(UnknownTableError);
});

test("select reads only the named fields, in request order", async ({ sql, database }) => {
  await createTable(sql, database, {
    name: SENSORS,
    columns: [tag("site"), ...["a", "b", "c"].map((name) => field(name))],
  });
  const site = [{ site: "x" }, { site: "x" }];
  await writeData(
    sql,
    database,
    batchOf(SENSORS, [0, 1], { a: [1, null], b: [2, 2], c: [3, null] }, site),
  );

  const select = ["c", "a"] as ColumnName[];
  const { columns, rows } = await read(sql, { database, table: SENSORS, range: ALL_TIME, select });
  expect(columns.map(({ name }) => name)).toEqual(["site", "c", "a"]);
  // Time 1 holds only `b`.
  expect(await Array.fromAsync(rows)).toEqual([[0, "x", 3, 1]]);
});

test("a tag in select is refused", async ({ sql, database }) => {
  await createTable(sql, database, { name: SENSORS, columns: [tag("site"), field("a")] });
  const select = ["site"] as ColumnName[];
  await expect(read(sql, { database, table: SENSORS, range: ALL_TIME, select })).rejects.toThrow(
    ColumnKindError,
  );
  expect(await busyBackends(sql)).toEqual([]);
});

test.for([
  ["before the first next()", () => {}],
  ["during a fetch", (rows: AsyncIterator<unknown>) => void rows.next()],
] as const)("return() %s ends the read", async ([, before], { sql, database }) => {
  await createTable(sql, database, { name: SENSORS, columns: [field("value")] });
  // Past one cursor batch, so the cursor is still open when a fetch lands.
  const time = Array.from({ length: BATCH_POINTS + 1 }, (_, i) => i);
  await writeData(sql, database, batchOf(SENSORS, time, { value: time }));
  const { rows } = await read(sql, { database, table: SENSORS, range: ALL_TIME });
  before(rows);
  await rows.return();
  expect(await busyBackends(sql)).toEqual([]);
});

test("a row split across batches is joined", async ({ sql, database }) => {
  // 3 fields × 3,334 times: the 10,000-point batch boundary splits the last row.
  const time = Array.from({ length: 3_334 }, (_, i) => i);
  await createTable(sql, database, {
    name: SENSORS,
    columns: ["a", "b", "c"].map((name) => field(name)),
  });
  await writeData(sql, database, batchOf(SENSORS, time, { a: time, b: time, c: time }));

  const rows = await readRows(sql, database, SENSORS);
  expect(rows).toHaveLength(3_334);
  expect(rows.at(-1)).toEqual([3_333, 3_333, 3_333, 3_333]);
});

// Past ±2^53 µs, so read back as the nearest `number`.
test("rows at either end of the wire's years read back", async ({ sql, database }) => {
  const from = Temporal.Instant.from("0001-01-01T00:00:00Z");
  const to = Temporal.Instant.from("9999-12-31T23:59:59.999999Z");
  const time = [from, to.subtract({ seconds: 1 })].map(toEpochMicroseconds);
  await createTable(sql, database, { name: SENSORS, columns: [field("value")] });
  await writeData(sql, database, batchOf(SENSORS, time, { value: [1, 2] }));
  const { rows } = await read(sql, { database, table: SENSORS, range: { from, to } });
  expect(await Array.fromAsync(rows)).toEqual([
    [time[0], 1],
    [time[1], 2],
  ]);
});
