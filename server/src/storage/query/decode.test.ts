import { expect, test } from "vitest";
import type { AggregateFn } from "#aggregation.ts";
import { columnFrom, tag } from "#test-utils.ts";
import type { ColumnName } from "#types.ts";
import type { ColumnId, TagSetId } from "../types.ts";
import { decodeResult } from "./decode.ts";
import type { ResolvedQuery } from "./resolve.ts";

const A = "a" as ColumnName;
const CH = "ch" as ColumnName;

const A_COLUMN = { ...columnFrom(A), unit: "dB" };
const CH_COLUMN = tag(CH);
const A_ID = 1 as ColumnId;
const agg = (fn: AggregateFn) => ({ column: A_COLUMN, columnId: A_ID, fn, sqlFn: fn });

const RANGE = {
  from: Temporal.Instant.from("2020-01-01T12:00:00Z"),
  to: Temporal.Instant.from("2020-01-01T12:00:04Z"),
};

const resolved = (over: Partial<ResolvedQuery>): ResolvedQuery => ({
  range: RANGE,
  tagSets: [],
  everyTagSet: true,
  dimensions: [],
  aggregations: [],
  ...over,
});

test("a field index decodes to its bucket's exact lower edge, carrying its column", () => {
  const grid = { start: 0.1, end: 0.4, width: 0.1, count: 3 };
  const query = resolved({
    dimensions: [{ kind: "field", column: A_COLUMN, columnId: A_ID, grid }],
    aggregations: [agg("avg")],
  });
  const result = decodeResult(query, [
    [1, 5, 2],
    [3, 7, 1],
  ]);
  expect(result).toStrictEqual({
    dimensions: [{ kind: "field", column: A_COLUMN, grid, values: [0.1, 0.3] }],
    aggregations: [{ column: A_COLUMN, fn: "avg", values: [5, 7] }],
    stats: { points: 3 },
  });
});

test("a tag index decodes to its group's value", () => {
  const groups = [
    { value: "1", tagSetIds: [7 as TagSetId] },
    { value: "2", tagSetIds: [8 as TagSetId] },
  ];
  const query = resolved({ dimensions: [{ kind: "tag", column: CH_COLUMN, groups }] });
  expect(decodeResult(query, [[1], [0]]).dimensions[0]).toEqual({
    kind: "tag",
    column: CH_COLUMN,
    values: ["2", "1"],
  });
});

test("a null cell stays null; a count answers 0", () => {
  const query = resolved({
    aggregations: [agg("avg"), agg("count")],
  });
  const result = decodeResult(query, [
    [null, null],
    [5, 5],
  ]);
  expect(result.aggregations[0]!.values).toEqual([null, 5]);
  expect(result.aggregations[1]!.values).toEqual([0, 5]);
});

test("no rows leaves every column empty but keeps its grid", () => {
  const grid = { start: 0, end: 10, width: 5, count: 2 };
  const query = resolved({
    dimensions: [{ kind: "time", grid }],
    aggregations: [agg("avg")],
  });
  expect(decodeResult(query, [])).toEqual({
    dimensions: [{ kind: "time", grid, values: [] }],
    aggregations: [{ column: A_COLUMN, fn: "avg", values: [] }],
    stats: { points: 0 },
  });
});

test("a field dimension with no data in range has a null grid", () => {
  const query = resolved({
    dimensions: [{ kind: "field", column: A_COLUMN, columnId: A_ID, grid: null }],
  });
  expect(decodeResult(query, []).dimensions[0]).toEqual({
    kind: "field",
    column: A_COLUMN,
    grid: null,
    values: [],
  });
});
