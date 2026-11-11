import { expect, test } from "vitest";
import type { ColumnId } from "../types.ts";
import type { SqlPlan } from "./plan.ts";
import { renderSql } from "./render.ts";

test("a non-finite number never reaches the text", () => {
  const plan: SqlPlan = {
    range: {
      from: Temporal.Instant.from("2020-01-01T12:00:00Z"),
      to: Temporal.Instant.from("2020-01-01T12:00:04Z"),
    },
    shape: "rows",
    scans: [{ column: 1 as ColumnId, grid: { start: 0, end: Infinity, width: 5, count: 2 } }],
    dims: [{ kind: "field", scan: 0 }],
    aggs: [{ fn: "avg", scan: 0 }],
  };
  expect(() => renderSql(plan)).toThrow("Non-finite number in SQL plan");
});
