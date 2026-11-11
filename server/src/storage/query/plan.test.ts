import { expect, test } from "vitest";
import { field, tag } from "#test-utils.ts";
import type { ColumnId, TagSetId } from "../types.ts";
import { planQuery } from "./plan.ts";
import type { ResolvedQuery } from "./resolve.ts";
import type { Grid } from "./types.ts";

const RANGE = {
  from: Temporal.Instant.from("2020-01-01T12:00:00Z"),
  to: Temporal.Instant.from("2020-01-01T12:00:04Z"),
};

const A = field("a");
const CH = tag("ch");

const GRID: Grid = { start: 0, end: 10, width: 5, count: 2 };

const set = (id: number, ch: string) => ({ id: id as TagSetId, tags: { ch } });

const resolved = (over: Partial<ResolvedQuery>): ResolvedQuery => ({
  range: RANGE,
  tagSets: [],
  everyTagSet: true,
  dimensions: [],
  aggregations: [],
  ...over,
});

test("tagRows carry each set's group index; everyTagSet drops the tag_set_id qual", () => {
  const query = resolved({
    dimensions: [
      { kind: "time", grid: GRID },
      {
        kind: "tag",
        column: CH,
        groups: [
          { value: "1", tagSetIds: [7, 9] as TagSetId[] },
          { value: "2", tagSetIds: [8] as TagSetId[] },
        ],
      },
    ],
    aggregations: [{ column: A, columnId: 1 as ColumnId, fn: "avg", sqlFn: "avg" }],
    tagSets: [set(7, "1"), set(8, "2"), set(9, "1")],
  });

  expect(planQuery(query).tagRows).toEqual([
    [7, 0],
    [8, 1],
    [9, 0],
  ]);
  expect(planQuery(query).tagSetIds).toBeUndefined();
  expect(planQuery({ ...query, everyTagSet: false }).tagSetIds).toEqual([7, 8, 9]);
});
