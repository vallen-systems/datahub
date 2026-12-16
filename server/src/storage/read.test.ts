import { describe, expect, vi } from "vitest";
import {
  ColumnKindError,
  IncompatibleAggregateFnError,
  QueryAbortedError,
  QueryTimeoutError,
  UnavailableError,
  UnknownColumnError,
  UnknownDatabaseError,
  UnknownTableError,
} from "#errors.ts";
import { columnFrom, field, tag } from "#test-utils.ts";
import type { ColumnName, DatabaseName, Microseconds, Milliseconds, TableName } from "#types.ts";
import { toEpochMicroseconds } from "#utils.ts";
import { createSqlClient, type SqlClient } from "./client.ts";
import type { Aggregation } from "./query/types.ts";
import { BATCH_POINTS, read, type ReadQuery } from "./read.ts";
import {
  ALL_TIME,
  batchOf,
  busyBackends,
  createTable,
  fillBatches,
  readAll,
  readRows,
  test,
  writeData,
} from "./test-utils/index.ts";

const SENSORS = "sensors" as TableName;
const TIMEOUT = 10_000 as Milliseconds;
const TEN_US = 10 as Microseconds;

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
  const { columns, rows } = await readAll(sql, {
    database,
    table: SENSORS,
    range: ALL_TIME,
    select,
  });
  expect(columns.map(({ name }) => name)).toEqual(["site", "c", "a"]);
  // Time 1 holds only `b`.
  expect(rows).toEqual([[0, "x", 3, 1]]);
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
  const { columns, rows } = await readAll(sql, {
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
  expect(rows).toEqual([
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
  const { rows } = await readAll(sql, {
    database,
    table: SENSORS,
    range,
    interval: (7 * 86_400_000_000) as Microseconds,
    select: [{ fn: "count", column: "a" }] as Aggregation[],
  });
  // From the Unix epoch, a Thursday, the bucket would start on 1999-12-30.
  expect(rows).toEqual([[toEpochMicroseconds(Temporal.Instant.from("2000-01-03T00:00:00Z")), 2]]);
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
  const { columns, rows } = await readAll(sql, {
    database,
    table: SENSORS,
    range: ALL_TIME,
    interval: TEN_US,
    select,
  });
  expect(columns.map(({ name }) => name)).toEqual(["max(max(RMSS))", "count(count(RMSS))"]);
  expect(rows).toEqual([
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
  "%s in select is refused, freeing the connection",
  async ([, selection, error], { sql, database }) => {
    await createTable(sql, database, {
      name: SENSORS,
      columns: [tag("site"), field("a"), columnFrom("RMSS", "max")],
    });
    const query = { database, table: SENSORS, range: ALL_TIME, ...selection } as ReadQuery;
    await expect(readAll(sql, query)).rejects.toThrow(error);
    expect(await busyBackends(sql)).toEqual([]);
  },
);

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
  const { rows } = await readAll(sql, { database, table: SENSORS, range: { from, to } });
  expect(rows).toEqual([
    [time[0], 1],
    [time[1], 2],
  ]);
});

describe("read", () => {
  const BATCHES = 3;
  const QUERY = (database: DatabaseName): ReadQuery => ({
    database,
    table: SENSORS,
    range: ALL_TIME,
  });

  const fill = (sql: SqlClient, database: DatabaseName) =>
    fillBatches(sql, database, SENSORS, BATCHES);

  test.for([
    ["drained", (rows: ReadableStream) => Array.fromAsync(rows)],
    [
      "cancelled mid-stream",
      async (rows: ReadableStream) => {
        const reader = rows.getReader();
        await reader.read();
        await reader.cancel();
      },
    ],
  ] as const)("%s, the stream has freed its connection", async ([, end], { sql, database }) => {
    await fill(sql, database);
    const { rows } = await read(sql, QUERY(database), { timeout: TIMEOUT });
    await end(rows);
    expect(await busyBackends(sql)).toEqual([]);
  });

  test("an empty read resolves with its columns and no batches", async ({ sql, database }) => {
    await createTable(sql, database, { name: SENSORS, columns: [field("value")] });
    const { columns, rows } = await read(sql, QUERY(database), { timeout: TIMEOUT });
    expect(columns.map((c) => c.name)).toEqual(["value"]);
    expect(await Array.fromAsync(rows)).toEqual([]);
  });

  test("a probe resolves its columns without scanning and frees the connection", async ({
    sql,
    database,
  }) => {
    await fill(sql, database);
    await sql.begin(async (tx) => {
      await tx`LOCK TABLE data IN ACCESS EXCLUSIVE MODE`;
      // A scan would wait on the lock, then time out.
      const { columns } = await read(sql, QUERY(database), {
        probe: true,
        timeout: 300 as Milliseconds,
      });
      expect(columns.map((c) => c.name)).toEqual(["value"]);
    });
    expect(await busyBackends(sql)).toEqual([]);
  });

  test("a first fetch past the timeout rejects and frees the connection", async ({
    sql,
    database,
  }) => {
    await fill(sql, database);
    await sql.begin(async (tx) => {
      await tx`LOCK TABLE data IN ACCESS EXCLUSIVE MODE`;
      const reading = read(sql, QUERY(database), { timeout: 300 as Milliseconds });
      await expect(reading).rejects.toThrow(QueryTimeoutError);
    });
    expect(await busyBackends(sql)).toEqual([]);
  });

  test("a read queued for a connection is withdrawn by its signal", async ({
    sql,
    database,
    postgresUrl,
  }) => {
    await fill(sql, database);
    const one = createSqlClient(postgresUrl, { max: 1 });
    const held = Promise.withResolvers<void>();
    const holding = one.begin(() => held.promise);
    try {
      const abort = new AbortController();
      const reading = read(one, QUERY(database), { timeout: TIMEOUT, signal: abort.signal });
      await expect.poll(() => one.stats.waiting).toBe(1);
      abort.abort();
      await expect(reading).rejects.toThrow(QueryAbortedError);
    } finally {
      held.resolve();
      await holding;
      await one.end();
    }
  });

  test("a consumer that stops pulling loses its connection to the idle timeout", async ({
    sql,
    database,
    postgresUrl,
  }) => {
    await fill(sql, database);
    await using reader = createSqlClient(postgresUrl, {
      max: 1,
      connection: { idle_in_transaction_session_timeout: 1_000 },
    });
    const { rows } = await read(reader, QUERY(database), { timeout: TIMEOUT });
    await vi.waitUntil(async () => (await busyBackends(sql)).length === 0, { timeout: 5_000 });
    // The batches already in, then the fetch on the lost connection.
    await expect(Array.fromAsync(rows)).rejects.toThrow(UnavailableError);
    expect(await reader`SELECT 1 AS one`).toEqual([{ one: 1 }]);
  });
});
