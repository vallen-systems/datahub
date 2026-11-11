import { expect } from "vitest";
import { columnFrom, tag } from "#test-utils.ts";
import type { ColumnName, Microseconds, DatabaseName, TableName } from "#types.ts";
import type { SqlClient } from "../client.ts";
import { batchOf, createTable, test, writeData } from "../test-utils/index.ts";
import { answersEmpty, resolveQuery } from "./resolve.ts";
import type { Query } from "./types.ts";

const AMP = "amp" as ColumnName;
const CH = "ch" as ColumnName;
const S = "s" as TableName;

const T0 = Temporal.Instant.from("2020-01-01T12:00:00Z");
const T1 = Temporal.Instant.from("2020-01-01T12:00:01Z");
const T2 = Temporal.Instant.from("2020-01-01T12:00:02Z");

/** One float column and one tag column; 10 under `ch=1`, 40 under `ch=2`. */
async function setup(sql: SqlClient, database: DatabaseName) {
  await createTable(sql, database, { name: S, columns: [columnFrom(AMP), tag(CH)] });
  await writeData(
    sql,
    database,
    batchOf(S, [T0, T1], { [AMP]: [10, 40] }, [{ ch: "1" }, { ch: "2" }]),
  );
}

const query = (database: DatabaseName, over: Partial<Query> = {}): Query => ({
  database,
  table: S,
  range: { from: T0, to: T2 },
  filters: { tags: {} },
  dimensions: [],
  aggregations: [{ column: AMP, fn: "avg" }],
  ...over,
});

test("a column missing or used against its kind is refused", async ({ sql, database }) => {
  await setup(sql, database);
  const refuses = (over: Partial<Query>, message: string) =>
    expect(resolveQuery(sql, query(database, over))).rejects.toThrow(message);

  await refuses(
    { aggregations: [{ column: "nope" as ColumnName, fn: "avg" }] },
    "Unknown column: s/nope",
  );
  await refuses({ aggregations: [{ column: CH, fn: "avg" }] }, "Not a field: s/ch");
  await refuses({ dimensions: [{ kind: "tag", column: AMP }] }, "Not a tag: s/amp");
  await refuses({ dimensions: [{ kind: "field", column: CH }] }, "Not a field: s/ch");
  await refuses({ filters: { tags: { [AMP]: "10" } } }, "Not a tag: s/amp");
});

test("without a filter or a breakout no tag set is fetched", async ({ sql, database }) => {
  await setup(sql, database);
  const resolved = await resolveQuery(sql, query(database));
  expect(resolved.tagSets).toEqual([]);
  expect(resolved.everyTagSet).toBe(true);
  expect(answersEmpty(resolved)).toBe(false);
});

test("a filter narrows the sets; one matching nothing answers empty", async ({ sql, database }) => {
  await setup(sql, database);
  const one = await resolveQuery(sql, query(database, { filters: { tags: { ch: "1" } } }));
  expect(one.tagSets.map((set) => set.tags)).toEqual([{ ch: "1" }]);
  expect(one.everyTagSet).toBe(false);

  const none = await resolveQuery(sql, query(database, { filters: { tags: { ch: "9" } } }));
  expect(answersEmpty(none)).toBe(true);
});

test("a breakout groups by value and drops the sets lacking its key", async ({ sql, database }) => {
  await setup(sql, database);
  await writeData(sql, database, batchOf(S, [T0], { [AMP]: [99] }));

  const resolved = await resolveQuery(
    sql,
    query(database, { dimensions: [{ kind: "tag", column: CH }] }),
  );
  expect(resolved.dimensions[0]).toMatchObject({
    kind: "tag",
    column: { name: CH },
    groups: [{ value: "1" }, { value: "2" }],
  });
  // The tagless set matches the empty filter but belongs to no group, so not every set is in.
  expect(resolved.everyTagSet).toBe(false);
  expect(resolved.tagSets).toHaveLength(2);
});

test("a field grid spans the data in range under the matching sets", async ({ sql, database }) => {
  await setup(sql, database);
  const resolved = await resolveQuery(
    sql,
    query(database, {
      filters: { tags: { ch: "2" } },
      dimensions: [{ kind: "field", column: AMP, buckets: { width: 5 } }],
    }),
  );
  // Only the 40 is under ch=2.
  expect(resolved.dimensions[0]).toMatchObject({
    kind: "field",
    column: { name: AMP },
    grid: { start: 40, end: 45, width: 5, count: 1 },
  });
});

test("a field dimension with no data in range has no grid and answers empty", async ({
  sql,
  database,
}) => {
  await setup(sql, database);
  const resolved = await resolveQuery(
    sql,
    query(database, {
      range: { from: T2, to: T2.add({ seconds: 1 }) },
      dimensions: [{ kind: "field", column: AMP }],
    }),
  );
  expect(resolved.dimensions[0]).toMatchObject({ grid: null });
  expect(answersEmpty(resolved)).toBe(true);
});

test("both ceilings refuse before the aggregation scan", async ({ sql, database }) => {
  await setup(sql, database); // amp 10 to 40 over 2 s
  const time = (width: number) =>
    ({ kind: "time", buckets: { width: width as Microseconds } }) as const;
  const field = (width: number) => ({ kind: "field", column: AMP, buckets: { width } }) as const;

  await expect(
    resolveQuery(sql, query(database, { dimensions: [time(1), field(1)] })),
  ).rejects.toThrow(/62000000 cells over the 1000000 ceiling/);

  await expect(
    resolveQuery(sql, query(database, { dimensions: [time(1_000_000), field(0.01)] })),
  ).rejects.toThrow(/3001 fields over the 1000 ceiling/);
});
