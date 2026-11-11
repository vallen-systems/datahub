import { expect } from "vitest";
import { columnFrom, tag } from "#test-utils.ts";
import type { ColumnName, Microseconds, TableName } from "#types.ts";
import { batchOf, compressChunks, createTable, test, writeData } from "../test-utils/index.ts";
import { planQuery } from "./plan.ts";
import { renderSql } from "./render.ts";
import { resolveQuery } from "./resolve.ts";
import type { Query } from "./types.ts";

const A = "amplitude" as ColumnName;
const B = "frequency" as ColumnName;
const CH = "ch" as ColumnName;
const TABLE = "t" as TableName;
const EPOCH = Temporal.Instant.from("2020-01-01T00:00:00Z");
const CHUNKS = 2;

const TIME = { kind: "time", buckets: { width: 86_400_000_000 as Microseconds } } as const;
const TAG = { kind: "tag", column: CH } as const;
const HISTOGRAM = { kind: "field", column: A, buckets: { width: 1 } } as const;

// A contract with TimescaleDB, not with our results: one VectorAgg per chunk and scan. An upgrade
// or a rewrite of the SQL that gains or loses VectorAgg on a shape fails here.
const SHAPES: { name: string; query: Partial<Query>; vectorAggs: number }[] = [
  {
    name: "no dimensions",
    query: { aggregations: [{ column: A, fn: "sum" }] },
    vectorAggs: CHUNKS,
  },
  {
    name: "time",
    query: { dimensions: [TIME], aggregations: [{ column: A, fn: "sum" }] },
    vectorAggs: CHUNKS,
  },
  {
    name: "time, tag filter",
    query: {
      filters: { tags: { [CH]: "1" } },
      dimensions: [TIME],
      aggregations: [{ column: A, fn: "sum" }],
    },
    vectorAggs: CHUNKS,
  },
  {
    name: "two columns × time",
    query: {
      dimensions: [TIME],
      aggregations: [
        { column: A, fn: "sum" },
        { column: B, fn: "avg" },
      ],
    },
    vectorAggs: 2 * CHUNKS,
  },
  {
    name: "time × histogram",
    query: { dimensions: [TIME, HISTOGRAM], aggregations: [{ column: A, fn: "count" }] },
    vectorAggs: CHUNKS,
  },
  {
    name: "tag × time",
    query: { dimensions: [TAG, TIME], aggregations: [{ column: A, fn: "sum" }] },
    vectorAggs: CHUNKS,
  },
  {
    name: "tag × time, last on another column",
    query: {
      dimensions: [TAG, TIME],
      aggregations: [
        { column: A, fn: "sum" },
        { column: B, fn: "last" },
      ],
    },
    vectorAggs: CHUNKS,
  },
  // Not vectorized yet; flip when that changes.
  {
    name: "last",
    query: { dimensions: [TIME], aggregations: [{ column: A, fn: "last" }] },
    vectorAggs: 0,
  },
  {
    name: "histogram × other column",
    query: { dimensions: [HISTOGRAM], aggregations: [{ column: B, fn: "avg" }] },
    vectorAggs: 0,
  },
];

test.for(SHAPES)(
  "$name: $vectorAggs VectorAgg",
  async ({ query, vectorAggs }, { sql, database }) => {
    await createTable(sql, database, {
      name: TABLE,
      columns: [columnFrom(A), columnFrom(B), tag(CH)],
    });
    // Two tag sets over two one-day chunks, compressed: VectorAgg runs only on the columnstore.
    const day2 = EPOCH.add({ hours: 24 });
    await writeData(
      sql,
      database,
      batchOf(TABLE, [EPOCH, day2, EPOCH, day2], { [A]: [1, 2, 3, 4], [B]: [5, 6, 7, 8] }, [
        { ch: "1" },
        { ch: "1" },
        { ch: "2" },
        { ch: "2" },
      ]),
    );
    await compressChunks(sql);

    const resolved = await resolveQuery(sql, {
      database,
      table: TABLE,
      range: { from: EPOCH, to: EPOCH.add({ hours: 48 }) },
      filters: { tags: {} },
      dimensions: [],
      aggregations: [],
      ...query,
    });
    const { text, params } = renderSql(planQuery(resolved));
    const [row] = await sql.unsafe(`EXPLAIN (FORMAT JSON) ${text}`, params);
    const nodes = JSON.stringify(row!["QUERY PLAN"]).match(/"Custom Plan Provider":"VectorAgg"/g);
    expect(nodes?.length ?? 0).toBe(vectorAggs);
  },
);
