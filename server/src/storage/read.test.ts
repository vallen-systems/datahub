import { expect, vi } from "vitest";
import {
  ColumnKindError,
  IncompatibleAggregateFnError,
  UnavailableError,
  UnknownColumnError,
  UnknownDatabaseError,
  UnknownTableError,
} from "#errors.ts";
import { columnFrom, field, tag } from "#test-utils.ts";
import type { ColumnName, DatabaseName, Microseconds, TableName } from "#types.ts";
import { toEpochMicroseconds } from "#utils.ts";
import { createSqlClient, type SqlClient } from "./client.ts";
import type { Aggregation } from "./query/types.ts";
import { BATCH_POINTS, read, type ReadQuery } from "./read.ts";
import { ALL_TIME, batchOf, createTable, readRows, test, writeData } from "./test-utils/index.ts";

const SENSORS = "sensors" as TableName;
const TEN_US = 10 as Microseconds;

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

test("rows are ordered by time, then tag set id", async ({ sql, database }) => {
  await createTable(sql, database, {
    name: SENSORS,
    columns: [tag("site"), field("x"), field("y")],
  });
  // One set per batch, so ids follow batch order: c, a, b. The last batch writes c's early times.
  const batches = [
    batchOf(SENSORS, [2], { x: [1], y: [2] }, [{ site: "c" }]),
    batchOf(SENSORS, [0, 1, 2], { x: [3, 4, 5], y: [6, null, 7] }, Array(3).fill({ site: "a" })),
    batchOf(SENSORS, [0, 1], { x: [8, 9], y: [null, 10] }, Array(2).fill({ site: "b" })),
    batchOf(SENSORS, [1, 0], { x: [11, 12], y: [13, null] }, Array(2).fill({ site: "c" })),
  ];
  for (const batch of batches) await writeData(sql, database, batch);

  expect(await readRows(sql, database, SENSORS)).toEqual([
    [0, "c", 12, null],
    [0, "a", 3, 6],
    [0, "b", 8, null],
    [1, "c", 11, 13],
    [1, "a", 4, null],
    [1, "b", 9, 10],
    [2, "c", 1, 2],
    [2, "a", 5, 7],
  ]);
});

test("aggregates per interval and tag set", async ({ sql, database }) => {
  await createTable(sql, database, {
    name: SENSORS,
    columns: [tag("site"), field("a", "int32"), field("b")],
  });
  const sites = ["x", "y", "x", "x", "x", "x"].map((site) => ({ site }));
  await writeData(
    sql,
    database,
    batchOf(
      SENSORS,
      [0, 7, 5, 12, 15, 31],
      { a: [1, 5, 2, 3, 1, 4], b: [9, null, null, 30, null, null] },
      sites,
    ),
  );

  // Buckets of 10 µs; `from` cuts the first one, and [20, 30) holds no point.
  const range = { from: Temporal.Instant.fromEpochNanoseconds(5_000n), to: ALL_TIME.to };
  const select = [
    { fn: "max", column: "a" },
    { fn: "avg", column: "b" },
    { fn: "count", column: "b" },
    { fn: "last", column: "a" },
  ] as Aggregation[];
  const { columns, rows } = await read(sql, {
    database,
    table: SENSORS,
    range,
    interval: TEN_US,
    select,
  });
  expect(columns).toEqual([
    tag("site"),
    { kind: "field", name: "max(a)", type: "int32" },
    { kind: "field", name: "avg(b)", type: "float64" },
    { kind: "field", name: "count(b)", type: "int64" },
    { kind: "field", name: "last(a)", type: "int32" },
  ]);
  expect(await Array.fromAsync(rows)).toEqual([
    [0, "x", 2, null, 0, 2],
    [0, "y", 5, null, 0, 5],
    [10, "x", 3, 30, 1, 1],
    [30, "x", 4, null, 0, 4],
  ]);
});

test("intervals align to 2000-01-03Z, a Monday; a point at `to` is excluded", async ({
  sql,
  database,
}) => {
  await createTable(sql, database, { name: SENSORS, columns: [field("a")] });
  const times = ["2000-01-05T00:00:00Z", "2000-01-09T23:00:00Z", "2000-01-10T00:00:00Z"];
  await writeData(
    sql,
    database,
    batchOf(
      SENSORS,
      times.map((t) => Temporal.Instant.from(t)),
      { a: [1, 2, 3] },
    ),
  );
  const range = { from: Temporal.Instant.from(times[0]!), to: Temporal.Instant.from(times[2]!) };
  const { rows } = await read(sql, {
    database,
    table: SENSORS,
    range,
    interval: (7 * 86_400_000_000) as Microseconds,
    select: [{ fn: "count", column: "a" }] as Aggregation[],
  });
  // From the Unix epoch, a Thursday, the bucket would start on 1999-12-30.
  expect(await Array.fromAsync(rows)).toEqual([
    [toEpochMicroseconds(Temporal.Instant.from("2000-01-03T00:00:00Z")), 2],
  ]);
});

test("a pre-aggregate re-aggregates with its own function, count as a sum, 0 over no points", async ({
  sql,
  database,
}) => {
  await createTable(sql, database, {
    name: SENSORS,
    columns: [columnFrom("RMSS", "max"), columnFrom("RMSS", "count")],
  });
  await writeData(
    sql,
    database,
    batchOf(SENSORS, [0, 1, 10], { "max(RMSS)": [3, 7, 2], "count(RMSS)": [4, 5, null] }),
  );
  const select = [
    { fn: "max", column: "max(RMSS)" },
    { fn: "count", column: "count(RMSS)" },
  ] as Aggregation[];
  const { columns, rows } = await read(sql, {
    database,
    table: SENSORS,
    range: ALL_TIME,
    interval: TEN_US,
    select,
  });
  expect(columns.map(({ name }) => name)).toEqual(["max(max(RMSS))", "count(count(RMSS))"]);
  expect(await Array.fromAsync(rows)).toEqual([
    [0, 7, 9],
    [10, 2, 0],
  ]);
});

test.for([
  ["a tag", { select: ["site"] }, ColumnKindError],
  ["an unknown field", { select: ["nope"] }, UnknownColumnError],
  [
    "an unknown column",
    { interval: TEN_US, select: [{ fn: "max", column: "nope" }] },
    UnknownColumnError,
  ],
  [
    "an aggregate over a tag",
    { interval: TEN_US, select: [{ fn: "count", column: "site" }] },
    ColumnKindError,
  ],
  [
    "another function over a pre-aggregate",
    { interval: TEN_US, select: [{ fn: "avg", column: "max(RMSS)" }] },
    IncompatibleAggregateFnError,
  ],
] as [string, object, new (...args: never[]) => Error][])(
  "%s in select is refused",
  async ([, selection, error], { sql, database }) => {
    await createTable(sql, database, {
      name: SENSORS,
      columns: [tag("site"), field("a"), columnFrom("RMSS", "max")],
    });
    const query = { database, table: SENSORS, range: ALL_TIME, ...selection } as ReadQuery;
    await expect(read(sql, query)).rejects.toThrow(error);
    expect(await busyBackends(sql)).toEqual([]);
  },
);

test.for([
  ["before the first next()", () => {}],
  ["during a fetch", (rows: AsyncIterator<unknown>) => void rows.next()],
] as const)("return() %s ends the read", async ([, before], { sql, database }) => {
  await createTable(sql, database, { name: SENSORS, columns: [field("value")] });
  // Past two cursor batches, so the one fetched ahead leaves the cursor open.
  const time = Array.from({ length: 2 * BATCH_POINTS + 1 }, (_, i) => i);
  await writeData(sql, database, batchOf(SENSORS, time, { value: time }));
  const { rows } = await read(sql, { database, table: SENSORS, range: ALL_TIME });
  before(rows);
  await rows.return();
  expect(await busyBackends(sql)).toEqual([]);
});

test("a row split across batches is joined", async ({ sql, database }) => {
  // 3 fields per row and a batch size not divisible by 3: the first batch boundary splits a row.
  const time = Array.from({ length: Math.ceil(BATCH_POINTS / 3) }, (_, i) => i);
  await createTable(sql, database, {
    name: SENSORS,
    columns: ["a", "b", "c"].map((name) => field(name)),
  });
  await writeData(sql, database, batchOf(SENSORS, time, { a: time, b: time, c: time }));

  const rows = await readRows(sql, database, SENSORS);
  const last = time.length - 1;
  expect(rows).toHaveLength(time.length);
  expect(rows.at(-1)).toEqual([last, last, last, last]);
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

test("a backend terminated between cursor batches fails the read", async ({
  sql,
  database,
  postgresUrl,
}) => {
  const time = Array.from({ length: 3 * BATCH_POINTS }, (_, i) => i);
  await createTable(sql, database, { name: SENSORS, columns: [field("value")] });
  await writeData(sql, database, batchOf(SENSORS, time, { value: time }));
  const { promise: lost, resolve: onclose } = Promise.withResolvers<void>();
  const reader = createSqlClient(postgresUrl, { max: 1, onclose: () => onclose() });
  try {
    const { rows } = await read(reader, { database, table: SENSORS, range: ALL_TIME });
    for (let i = 0; i < BATCH_POINTS / 2; i++) await rows.next();
    await sql`
      SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND xact_start IS NOT NULL
    `;
    // Processed before the next fetch is sent: the window where the loss went unnoticed.
    await lost;

    const err = await Array.fromAsync(rows).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnavailableError);
    await vi.waitUntil(async () => (await busyBackends(sql)).length === 0, { timeout: 5_000 });
    expect(await readRows(reader, database, SENSORS)).toHaveLength(time.length);
  } finally {
    await reader.end();
  }
});
