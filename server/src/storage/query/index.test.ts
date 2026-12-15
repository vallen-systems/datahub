import postgres from "postgres";
import { expect } from "vitest";
import { AGGREGATE_FNS, type AggregateFn } from "#aggregation.ts";
import {
  IncompatibleAggregateFnError,
  QueryAbortedError,
  UnknownDatabaseError,
  UnknownTableError,
} from "#errors.ts";
import { columnFrom, tag } from "#test-utils.ts";
import type { ColumnName, Microseconds, Milliseconds, DatabaseName, TableName } from "#types.ts";
import { toEpochMicroseconds as us } from "#utils.ts";
import type { SqlClient } from "../client.ts";
import { deleteData } from "../databases.ts";
import { batchOf, createTable, test, writeData } from "../test-utils/index.ts";
import { runQuery } from "./index.ts";
import type { Query, TagFilter } from "./types.ts";

const TIMEOUT = 10_000 as Milliseconds;

const FREQUENCY = "frequency" as ColumnName;
const AMPLITUDE = "amplitude" as ColumnName;
const ENERGY = "energy" as ColumnName;
const COUNT_AMPLITUDE = "count(amplitude)" as ColumnName;
const CH = "ch" as ColumnName;
const UNIT = "unit" as ColumnName;

const S = "s" as TableName;

const instant = (iso: string) => Temporal.Instant.from(iso);
const T0 = instant("2020-01-01T12:00:00Z");
const T1 = instant("2020-01-01T12:00:01Z");
const T2 = instant("2020-01-01T12:00:02Z");
const T3 = instant("2020-01-01T12:00:03Z");
const T4 = instant("2020-01-01T12:00:04Z");

const seconds = (n: number) => (n * 1_000_000) as Microseconds;

const query = (database: DatabaseName, over: Partial<Query> = {}): Query => ({
  database,
  table: S,
  range: { from: T0, to: T4 },
  filters: { tags: {} },
  dimensions: [],
  aggregations: [],
  ...over,
});

/** Three field columns, one row a second. Energy has no point at T0: a gap the joins must show. */
async function setupFields(sql: SqlClient, database: DatabaseName) {
  await createTable(sql, database, {
    name: S,
    columns: [columnFrom(FREQUENCY), columnFrom(AMPLITUDE), columnFrom(ENERGY)],
  });
  await writeData(
    sql,
    database,
    batchOf(S, [T0, T1, T2, T3], {
      [FREQUENCY]: [100, 200, 300, 400],
      [AMPLITUDE]: [10, 20, 30, 40],
      [ENERGY]: [null, 2, 3, 4],
    }),
  );
}

/** Two tag columns over three sets: `ch=1` is split by `unit`, so a group is not a set. */
async function setupTags(sql: SqlClient, database: DatabaseName) {
  await createTable(sql, database, {
    name: S,
    columns: [columnFrom(AMPLITUDE), tag(CH), tag(UNIT)],
  });
  const tags = [
    { ch: "1", unit: "a" },
    { ch: "1", unit: "b" },
    { ch: "2", unit: "a" },
  ];
  await writeData(
    sql,
    database,
    batchOf(S, [T0, T0, T0, T1, T1, T1], { [AMPLITUDE]: [10, 30, 50, 20, 40, 60] }, [
      ...tags,
      ...tags,
    ]),
  );
}

/** Pre-aggregated columns, each holding one stored window per second. */
async function setupStored(sql: SqlClient, database: DatabaseName) {
  await createTable(sql, database, {
    name: S,
    columns: [
      columnFrom(AMPLITUDE, "count"),
      columnFrom(AMPLITUDE, "min"),
      columnFrom(AMPLITUDE, "var"),
      columnFrom(AMPLITUDE, "stddev"),
    ],
  });
  await writeData(
    sql,
    database,
    batchOf(S, [T0, T1, T2, T3], {
      [COUNT_AMPLITUDE]: [5, 7, 11, 13],
      "min(amplitude)": [4, 3, 2, 1],
      "var(amplitude)": [4, 2, 6, 6],
      "stddev(amplitude)": [4, 2, 6, 6],
    }),
  );
}

test("every aggregate function over one column", async ({ sql, database }) => {
  await setupFields(sql, database); // amplitudes 10, 20, 30, 40
  const result = await runQuery(
    sql,
    query(database, {
      aggregations: AGGREGATE_FNS.map((fn) => ({ column: AMPLITUDE, fn })),
    }),
    { timeout: TIMEOUT },
  );
  const values = Object.fromEntries(result.aggregations.map((agg) => [agg.fn, agg.values[0]]));
  expect(values).toMatchObject({
    count: 4,
    min: 10,
    max: 40,
    sum: 100,
    avg: 25,
    first: 10,
    last: 40,
  });
  // Postgres' variance() is var_samp(): the deviations 15,5,5,15 square to 500, over n−1 = 3.
  expect(values.var).toBeCloseTo(500 / 3, 10);
  expect(values.stddev).toBeCloseTo(Math.sqrt(500 / 3), 10);
});

test("a column with no row in range leaves the other column alone", async ({ sql, database }) => {
  await setupFields(sql, database); // energy has no point at T0
  const result = await runQuery(
    sql,
    query(database, {
      range: { from: T0, to: T1 },
      aggregations: [
        { column: AMPLITUDE, fn: "count" },
        { column: ENERGY, fn: "count" },
      ],
    }),
    { timeout: TIMEOUT },
  );
  expect(result.aggregations.map((agg) => agg.values)).toEqual([[1], [0]]);
  expect(result.stats.points).toBe(1);
});

test("a table answers empty before its first write and after a delete", async ({
  sql,
  database,
}) => {
  await createTable(sql, database, { name: S, columns: [columnFrom(AMPLITUDE)] });
  const counting = query(database, { aggregations: [{ column: AMPLITUDE, fn: "count" }] });

  // No row is no group, not a count of 0.
  expect((await runQuery(sql, counting, { timeout: TIMEOUT })).aggregations[0]!.values).toEqual([]);
  await writeData(sql, database, batchOf(S, [T0], { [AMPLITUDE]: [10] }));
  expect((await runQuery(sql, counting, { timeout: TIMEOUT })).aggregations[0]!.values).toEqual([
    1,
  ]);
  await deleteData(sql, database);
  expect((await runQuery(sql, counting, { timeout: TIMEOUT })).aggregations[0]!.values).toEqual([]);
});

test("time buckets carry their grid and only the buckets with data", async ({ sql, database }) => {
  await setupFields(sql, database);
  const result = await runQuery(
    sql,
    query(database, {
      dimensions: [{ kind: "time", buckets: { width: seconds(2) } }],
      aggregations: [
        { column: AMPLITUDE, fn: "avg" },
        { column: AMPLITUDE, fn: "last" },
      ],
    }),
    { timeout: TIMEOUT },
  );
  expect(result.dimensions[0]).toEqual({
    kind: "time",
    grid: { start: us(T0), end: us(T4), width: seconds(2), count: 2 },
    values: [us(T0), us(T2)],
  });
  expect(result.aggregations[0]!.values).toEqual([15, 35]); // avg(10,20), avg(30,40)
  expect(result.aggregations[1]!.values).toEqual([20, 40]);
});

test("a sub-millisecond time bucket comes back as exact epoch microseconds", async ({
  sql,
  database,
}) => {
  await createTable(sql, database, { name: S, columns: [columnFrom(AMPLITUDE)] });
  await writeData(sql, database, batchOf(S, [T0.add({ microseconds: 345 })], { [AMPLITUDE]: [1] }));
  const result = await runQuery(
    sql,
    query(database, {
      range: { from: T0, to: T0.add({ milliseconds: 1 }) },
      dimensions: [{ kind: "time", buckets: { width: 200 as Microseconds } }],
      aggregations: [{ column: AMPLITUDE, fn: "count" }],
    }),
    { timeout: TIMEOUT },
  );
  expect(result.dimensions[0]!.values).toEqual([us(T0) + 200]);
});

test("time buckets sit on the absolute grid, not on the range", async ({ sql, database }) => {
  await setupFields(sql, database);
  // 7 s divides neither the range nor its distance from the origin, so a grid anchored on the
  // range would come out visibly different. One bucket, bracketing the range on both sides.
  const edge = us(instant("2020-01-01T11:59:59Z"));
  const result = await runQuery(
    sql,
    query(database, {
      dimensions: [{ kind: "time", buckets: { width: seconds(7) } }],
      aggregations: [{ column: AMPLITUDE, fn: "avg" }],
    }),
    { timeout: TIMEOUT },
  );
  expect(result.dimensions[0]).toEqual({
    kind: "time",
    grid: { start: edge, end: edge + seconds(7), width: seconds(7), count: 1 },
    values: [edge],
  });
  expect(result.aggregations[0]!.values).toEqual([25]);
});

test("a range with no data keeps its grid and answers empty", async ({ sql, database }) => {
  await setupFields(sql, database);
  const result = await runQuery(
    sql,
    query(database, {
      range: { from: instant("2099-01-01T00:00:00Z"), to: instant("2099-01-01T00:00:04Z") },
      dimensions: [{ kind: "time", buckets: { width: seconds(2) } }],
      aggregations: [{ column: AMPLITUDE, fn: "avg" }],
    }),
    { timeout: TIMEOUT },
  );
  expect(result.dimensions[0]).toMatchObject({ grid: { count: 2 }, values: [] });
  expect(result.aggregations[0]!.values).toEqual([]);
});

test("every value of a 0.1 grid lands in its own bucket under its own label", async ({
  sql,
  database,
}) => {
  await createTable(sql, database, { name: S, columns: [columnFrom(AMPLITUDE)] });
  // 40.0, 40.1, …, 100.0: plain float width_bucket drops some of these one bucket low.
  const values = Array.from({ length: 601 }, (_, i) => (400 + i) / 10);
  const times = values.map((_, i) => T0.add({ milliseconds: i }));
  await writeData(sql, database, batchOf(S, times, { [AMPLITUDE]: values }));

  const result = await runQuery(
    sql,
    query(database, {
      dimensions: [{ kind: "field", column: AMPLITUDE, buckets: { width: 0.1 } }],
      aggregations: [{ column: AMPLITUDE, fn: "count" }],
    }),
    { timeout: TIMEOUT },
  );
  expect(result.dimensions[0]).toEqual({
    kind: "field",
    column: columnFrom(AMPLITUDE),
    grid: { start: 40, end: 100.1, width: 0.1, count: 601 },
    values,
  });
  expect(result.aggregations[0]!.values).toEqual(values.map(() => 1));
});

test("a field grid spans the data; another column's missing row aggregates to null", async ({
  sql,
  database,
}) => {
  await setupFields(sql, database);
  const result = await runQuery(
    sql,
    query(database, {
      dimensions: [{ kind: "field", column: AMPLITUDE, buckets: { width: 10 } }],
      aggregations: [
        { column: AMPLITUDE, fn: "count" },
        { column: ENERGY, fn: "avg" },
      ],
    }),
    { timeout: TIMEOUT },
  );
  expect(result.dimensions[0]).toMatchObject({
    grid: { start: 10, count: 4 },
    values: [10, 20, 30, 40],
  });
  expect(result.aggregations[0]!.values).toEqual([1, 1, 1, 1]);
  // Amplitude 10 is the row energy has no point on.
  expect(result.aggregations[1]!.values).toEqual([null, 2, 3, 4]);
  expect(result.stats.points).toBe(4 + 3);
});

test("first skips the null a missing row joins into its bucket", async ({ sql, database }) => {
  await setupFields(sql, database);
  const result = await runQuery(
    sql,
    query(database, {
      dimensions: [{ kind: "field", column: AMPLITUDE, buckets: { width: 40 } }],
      aggregations: [{ column: ENERGY, fn: "first" }],
    }),
    { timeout: TIMEOUT },
  );
  // The first bucket holds amplitudes 10, 20, 30; energy has no point at 10.
  expect(result.aggregations[0]!.values).toEqual([2, 4]);
});

test("time against a field buckets both, sparsely", async ({ sql, database }) => {
  await setupFields(sql, database);
  const result = await runQuery(
    sql,
    query(database, {
      dimensions: [
        { kind: "time", buckets: { width: seconds(2) } },
        { kind: "field", column: AMPLITUDE, buckets: { width: 20 } },
      ],
      aggregations: [{ column: AMPLITUDE, fn: "count" }],
    }),
    { timeout: TIMEOUT },
  );
  expect(result.dimensions[0]!.values).toEqual([us(T0), us(T0), us(T2), us(T2)]);
  expect(result.dimensions[1]!.values).toEqual([0, 20, 20, 40]);
  expect(result.aggregations[0]!.values).toEqual([1, 1, 1, 1]);
});

test("two field dimensions correlate their columns row by row", async ({ sql, database }) => {
  await setupFields(sql, database);
  const result = await runQuery(
    sql,
    query(database, {
      dimensions: [
        { kind: "field", column: AMPLITUDE, buckets: { width: 20 } },
        { kind: "field", column: FREQUENCY, buckets: { width: 200 } },
      ],
      aggregations: [{ column: AMPLITUDE, fn: "count" }],
    }),
    { timeout: TIMEOUT },
  );
  // Per row (amplitude, frequency): (20,200) and (30,300) share the middle cell.
  expect(result.dimensions[0]!.values).toEqual([0, 20, 40]);
  expect(result.dimensions[1]!.values).toEqual([0, 200, 400]);
  expect(result.aggregations[0]!.values).toEqual([1, 2, 1]);
  expect(result.stats.points).toBe(4 + 4);
});

test("a tag filter picks sets; without one they all collapse into one group", async ({
  sql,
  database,
}) => {
  await setupTags(sql, database);
  const avg = async (tags: TagFilter) => {
    const result = await runQuery(
      sql,
      query(database, { filters: { tags }, aggregations: [{ column: AMPLITUDE, fn: "avg" }] }),
      { timeout: TIMEOUT },
    );
    return result.aggregations[0]!.values;
  };

  expect(await avg({})).toEqual([35]); // every set: 10..60
  expect(await avg({ ch: "1" })).toEqual([25]); // both units of ch=1: 10,20,30,40
  expect(await avg({ ch: ["1", "2"], unit: "a" })).toEqual([35]); // 10,20,50,60
});

test("a tag breakout groups by value, weighing each set by its points", async ({
  sql,
  database,
}) => {
  await setupTags(sql, database);
  // ch=1 spans two sets of unequal size: 10, 20 (unit a) and 30, 40, 90 (unit b).
  await writeData(sql, database, batchOf(S, [T2], { [AMPLITUDE]: [90] }, [{ ch: "1", unit: "b" }]));
  const breakout = async (tags: TagFilter, fns: AggregateFn[]) => {
    const result = await runQuery(
      sql,
      query(database, {
        filters: { tags },
        dimensions: [{ kind: "tag", column: CH }],
        aggregations: fns.map((fn) => ({ column: AMPLITUDE, fn })),
      }),
      { timeout: TIMEOUT },
    );
    expect(result.dimensions[0]).toEqual({
      kind: "tag",
      column: tag(CH),
      values: ["1", "2"],
    });
    return { values: result.aggregations.map((agg) => agg.values), points: result.stats.points };
  };
  expect(await breakout({}, ["count", "min", "max", "sum", "avg"])).toEqual({
    values: [
      [5, 2],
      [10, 50],
      [90, 60],
      [190, 110],
      [38, 55],
    ],
    points: 7,
  });
  expect(await breakout({ unit: "a" }, ["avg"])).toEqual({ values: [[15, 55]], points: 4 });
});

test("a field dimension beside a tag breakout: rows join, then group by bucket and value", async ({
  sql,
  database,
}) => {
  await setupTags(sql, database); // ch=1: 10, 30, 20, 40; ch=2: 50, 60
  const result = await runQuery(
    sql,
    query(database, {
      dimensions: [
        { kind: "field", column: AMPLITUDE, buckets: { width: 40 } },
        { kind: "tag", column: CH },
      ],
      aggregations: [{ column: AMPLITUDE, fn: "count" }],
    }),
    { timeout: TIMEOUT },
  );
  expect(result.dimensions[0]!.values).toEqual([0, 40, 40]);
  expect(result.dimensions[1]!.values).toEqual(["1", "1", "2"]);
  expect(result.aggregations[0]!.values).toEqual([3, 1, 2]);
});

test("time after a tag breakout keeps groups only one column has", async ({ sql, database }) => {
  await createTable(sql, database, {
    name: S,
    columns: [columnFrom(FREQUENCY), columnFrom(AMPLITUDE), tag(CH)],
  });
  await writeData(
    sql,
    database,
    batchOf(
      S,
      [T0, T1, T0, T2, T3],
      { [FREQUENCY]: [100, null, null, 300, 400], [AMPLITUDE]: [null, 20, 50, 30, null] },
      [{ ch: "1" }, { ch: "1" }, { ch: "2" }, { ch: "2" }, { ch: "1" }],
    ),
  );
  const result = await runQuery(
    sql,
    query(database, {
      dimensions: [
        { kind: "tag", column: CH },
        { kind: "time", buckets: { width: seconds(2) } },
      ],
      aggregations: [
        { column: FREQUENCY, fn: "last" },
        { column: AMPLITUDE, fn: "avg" },
      ],
    }),
    { timeout: TIMEOUT },
  );
  // Each column owns a group the other has no point in; neither may go missing, whether its
  // scan merges per set (avg) or groups raw rows (last).
  expect(result.dimensions.map((dim) => dim.values)).toEqual([
    ["1", "1", "2", "2"],
    [us(T0), us(T2), us(T0), us(T2)],
  ]);
  expect(result.aggregations.map((agg) => agg.values)).toEqual([
    [100, 400, null, 300],
    [20, null, 50, 30],
  ]);
  expect(result.stats.points).toBe(6);
});

test("a filter matching no set answers empty without running the query", async ({
  sql,
  database,
}) => {
  await setupTags(sql, database);
  const result = await runQuery(
    sql,
    query(database, {
      filters: { tags: { ch: "9" } },
      aggregations: [{ column: AMPLITUDE, fn: "count" }],
    }),
    { timeout: TIMEOUT },
  );
  expect(result.aggregations[0]!.values).toEqual([]);
  expect(result.stats.points).toBe(0);
});

// Two stored windows per bucket: a plain count would answer 2.
test("a stored count re-aggregates by summing over a coarser bucket", async ({ sql, database }) => {
  await setupStored(sql, database);
  const result = await runQuery(
    sql,
    query(database, {
      dimensions: [{ kind: "time", buckets: { width: seconds(2) } }],
      aggregations: [{ column: COUNT_AMPLITUDE, fn: "count" }],
    }),
    { timeout: TIMEOUT },
  );
  expect(result.aggregations[0]!.values).toEqual([12, 24]); // 5+7, 11+13
  expect(result.aggregations[0]!.fn).toBe("count"); // the label names what is stored
  expect(result.stats.points).toBe(4); // windows, not the samples they counted
});

test("stored min keeps the minimum, stored var and stddev average their windows", async ({
  sql,
  database,
}) => {
  await setupStored(sql, database);
  const result = await runQuery(
    sql,
    query(database, {
      dimensions: [{ kind: "time", buckets: { width: seconds(2) } }],
      aggregations: [
        { column: "min(amplitude)" as ColumnName, fn: "min" },
        { column: "var(amplitude)" as ColumnName, fn: "var" },
        { column: "stddev(amplitude)" as ColumnName, fn: "stddev" },
      ],
    }),
    { timeout: TIMEOUT },
  );
  // A plain var over (4, 2) would answer 2.
  expect(result.aggregations.map((agg) => agg.values)).toEqual([
    [3, 1],
    [3, 6],
    [3, 6],
  ]);
});

test("another function over a stored pre-aggregate is refused", async ({ sql, database }) => {
  await setupStored(sql, database);
  await expect(
    runQuery(sql, query(database, { aggregations: [{ column: COUNT_AMPLITUDE, fn: "avg" }] }), {
      timeout: TIMEOUT,
    }),
  ).rejects.toThrow(new IncompatibleAggregateFnError("avg", "count"));
});

test("a missing table and a missing database are told apart", async ({ sql, database }) => {
  await expect(runQuery(sql, query(database), { timeout: TIMEOUT })).rejects.toThrow(
    new UnknownTableError(S),
  );
  const missing = "no-such-database" as DatabaseName;
  await expect(runQuery(sql, query(missing), { timeout: TIMEOUT })).rejects.toThrow(
    new UnknownDatabaseError(missing),
  );
});

test("an abort is reported before the first statement and while one is in flight", async ({
  sql,
  database,
}) => {
  await setupFields(sql, database);
  const spec = query(database, { aggregations: [{ column: AMPLITUDE, fn: "avg" }] });

  await expect(
    runQuery(sql, spec, { timeout: TIMEOUT, signal: AbortSignal.abort() }),
  ).rejects.toThrow(QueryAbortedError);

  const controller = new AbortController();
  const running = runQuery(sql, spec, { timeout: TIMEOUT, signal: controller.signal });
  controller.abort(); // past the up-front check: the transaction is already opening
  await expect(running).rejects.toThrow(QueryAbortedError);
});

// Faked: a real server gives no way to time a cancel onto COMMIT.
test("a cancel landing on COMMIT after the caller aborted is that abort", async () => {
  const controller = new AbortController();
  const sql = {
    begin: () => {
      controller.abort("gone");
      return Promise.reject(new postgres.PostgresError({ code: "57014" }));
    },
  } as unknown as SqlClient;
  await expect(
    runQuery(sql, query("db" as DatabaseName), { timeout: TIMEOUT, signal: controller.signal }),
  ).rejects.toMatchObject({ name: "QueryAbortedError", reason: "gone" });
});
