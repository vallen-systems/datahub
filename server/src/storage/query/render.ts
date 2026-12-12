import assert from "node:assert/strict";
import type { AggregateFn } from "#aggregation.ts";
import type { Microseconds } from "#types.ts";
import { epochMicrosExpr, timeBucketExpr } from "../time.ts";
import { lowered } from "./grid.ts";
import type { AggExpr, DimExpr, SqlPlan } from "./plan.ts";
import type { Grid } from "./types.ts";

/** Last column: the data points in each group, summed over its scans. */
const POINTS_COL = "points";

// Single source of column names; decode.ts reads columns by index, never respells these.
const dimCol = (i: number): string => `dim${i}`;
const aggCol = (i: number): string => `agg${i}`;

/** Every column the query answers, in order. */
const outputCols = (plan: SqlPlan): string[] => [
  ...plan.dims.map((_, i) => dimCol(i)),
  ...plan.aggs.map((_, i) => aggCol(i)),
  POINTS_COL,
];

// The only ways a runtime value is interpolated, with `timeBucketExpr`. A finite number cannot
// inject; an Instant's ISO spelling admits no quotes. Arrays go as parameters instead; everything else in the text
// derives from string literals, closed-union members, and array indices.
function num(n: number): string {
  assert(Number.isFinite(n), `Non-finite number in SQL plan: ${n}`);
  return String(n);
}

function instant(i: Temporal.Instant): string {
  return i.toString();
}

/** The bare bucket: TimescaleDB vectorizes a grouping on it, not on an expression over it. */
function timeExpr(grid: Grid): string {
  return timeBucketExpr(grid.width as Microseconds);
}

/** The scan's predicate takes the same bounds, so every row it passes gets an index in 1..count. */
function fieldExpr(scan: number, grid: Grid): string {
  const [lo, hi] = lowered(grid);
  return `width_bucket(d${scan}.value, ${num(lo)}, ${num(hi)}, ${num(grid.count)})`;
}

function dimSelect(plan: SqlPlan, dim: DimExpr, i: number): string {
  switch (dim.kind) {
    case "time":
      return `${timeExpr(dim.grid)} AS ${dimCol(i)}`;
    case "field":
      return `${fieldExpr(dim.scan, plan.scans[dim.scan]!.grid!)} AS ${dimCol(i)}`;
    case "tag":
      return dimCol(i);
  }
}

function aggFnExpr(fn: AggregateFn, scan: number, shape: SqlPlan["shape"]): string {
  const value = `d${scan}.value`;
  switch (fn) {
    case "count":
      return `count(${value})::float8`;
    case "var":
      return `variance(${value})`;
    case "first":
    case "last": {
      // A LEFT JOIN row can win the ordering with a null; `data.value` is NOT NULL otherwise.
      const filter = shape === "rows" ? ` FILTER (WHERE ${value} IS NOT NULL)` : "";
      return `${fn}(${value}, time)${filter}`;
    }
    case "min":
    case "max":
    case "sum":
    case "avg":
    case "stddev":
      return `${fn}(${value})`;
  }
}

function aggSelect({ fn, scan }: AggExpr, i: number, shape: SqlPlan["shape"]): string {
  return `${aggFnExpr(fn, scan, shape)} AS ${aggCol(i)}`;
}

/** Raw rows join on `(tag_set_id, time)` before grouping: a field dimension correlates columns. */
function rowsBody(plan: SqlPlan, tagJoin: string, groupBy: string): string {
  const joins = plan.scans.map((scan, i) =>
    i === 0 ? "d0" : `${scan.grid ? "INNER" : "LEFT"} JOIN d${i} USING (tag_set_id, time)`,
  );
  // `count(value)`, not `count(*)`: a LEFT JOIN row a scan has no point on is not its point.
  const points = plan.scans.map((_, i) => `count(d${i}.value)`).join(" + ");
  const selects = [
    ...plan.dims.map((dim, i) => dimSelect(plan, dim, i)),
    ...plan.aggs.map((agg, i) => aggSelect(agg, i, "rows")),
    `(${points})::float8 AS ${POINTS_COL}`,
  ];
  return [`SELECT ${selects.join(", ")}`, `FROM ${joins.join(" ")}${tagJoin}`, groupBy]
    .filter(Boolean)
    .join("\n");
}

/** A function's partial per tag set, beside the set's row count `n`, and its merge per group. */
function perSetAgg(fn: AggregateFn, i: number): { partial?: string; merge: string } {
  const p = `p${i}`;
  switch (fn) {
    case "count":
      return { merge: `sum(n) AS ${aggCol(i)}` };
    case "avg":
      return { partial: `sum(value) AS ${p}`, merge: `sum(${p}) / sum(n) AS ${aggCol(i)}` };
    case "min":
    case "max":
    case "sum":
      return { partial: `${fn}(value) AS ${p}`, merge: `${fn}(${p}) AS ${aggCol(i)}` };
    case "var":
    case "stddev":
    case "first":
    case "last":
      assert.fail(`${fn} has no per-set merge`);
  }
}

/** One scan's partials per time bucket and tag set, joined to their groups and merged. */
function perSetScan(plan: SqlPlan, s: number, groupBy: string, dimCols: string[]): string {
  const timeDims = plan.dims.flatMap((dim, i) => (dim.kind === "time" ? [i] : []));
  // `count(*)`: `data.value` is NOT NULL.
  const partials = [
    ...timeDims.map((i) => dimSelect(plan, plan.dims[i]!, i)),
    "tag_set_id",
    "count(*)::float8 AS n",
  ];
  const merges = [...dimCols];
  plan.aggs.forEach((agg, i) => {
    if (agg.scan !== s) return;
    const { partial, merge } = perSetAgg(agg.fn, i);
    if (partial) partials.push(partial);
    merges.push(merge);
  });
  merges.push(`sum(n) AS ${POINTS_COL}`);
  const keys = [...timeDims.map(dimCol), "tag_set_id"];
  const bySet = `SELECT ${partials.join(", ")} FROM d${s} GROUP BY ${keys.join(", ")}`;
  return `SELECT ${merges.join(", ")} FROM (${bySet}) a JOIN g USING (tag_set_id) ${groupBy}`;
}

/** Nothing correlates, so each scan aggregates alone and the aggregates join on the group keys. */
function groupedBody(plan: SqlPlan, tagJoin: string, groupBy: string, dimCols: string[]): string {
  const perScan = plan.scans.map((scan, s) => {
    if (scan.perSet) return perSetScan(plan, s, groupBy, dimCols);
    const selects = [
      ...plan.dims.map((dim, i) => dimSelect(plan, dim, i)),
      ...plan.aggs.flatMap((agg, i) => (agg.scan === s ? [aggSelect(agg, i, "grouped")] : [])),
      `count(*)::float8 AS ${POINTS_COL}`,
    ];
    return `SELECT ${selects.join(", ")} FROM d${s}${tagJoin}${groupBy ? ` ${groupBy}` : ""}`;
  });
  if (perScan.length === 1) return perScan[0]!;

  // `USING ()` is invalid. FULL, not CROSS: a scan with no rows must not empty the others.
  const on = dimCols.length ? `USING (${dimCols.join(", ")})` : "ON true";
  const from = perScan
    .map((sub, s) => `(${sub}) q${s}`)
    .reduce((left, right) => `${left} FULL JOIN ${right} ${on}`);
  // A group one scan has no row in comes back null there.
  const points = perScan.map((_, s) => `coalesce(q${s}.${POINTS_COL}, 0)`).join(" + ");
  const selects = outputCols(plan).map((col) => (col === POINTS_COL ? `${points} AS ${col}` : col));
  return `SELECT ${selects.join(", ")}\nFROM ${from}`;
}

/** Epoch µs straight from SQL, once per group. */
function epochTimes(plan: SqlPlan, body: string): string {
  const times = plan.dims.flatMap((dim, i) => (dim.kind === "time" ? [dimCol(i)] : []));
  if (!times.length) return body;
  const selects = outputCols(plan).map((col) =>
    times.includes(col) ? `${epochMicrosExpr(col)} AS ${col}` : col,
  );
  return `SELECT ${selects.join(", ")}\nFROM (${body}) b`;
}

/** Spell the plan out as SQL. Array values go as parameters; scalars are interpolated. */
export function renderSql(plan: SqlPlan): { text: string; params: number[][] } {
  const params: number[][] = [];
  const p = (value: number[]): string => `$${params.push(value)}`;

  const timeWhere = `time >= '${instant(plan.range.from)}'::timestamptz AND time < '${instant(plan.range.to)}'::timestamptz`;
  const tagSetWhere = plan.tagSetIds && `tag_set_id = ANY(${p(plan.tagSetIds)}::int8[])`;
  const ctes = plan.scans.map((scan, i) => {
    // A pure scan of `data`, so chunk exclusion is untouched and both quals are segmentby ones.
    // The predicate drops nulls too, so no null bucket can group.
    const bounds = scan.grid && lowered(scan.grid);
    const where = [
      `column_id = ${num(scan.column)}`,
      ...(tagSetWhere ? [tagSetWhere] : []),
      timeWhere,
      ...(bounds ? [`value >= ${num(bounds[0])} AND value < ${num(bounds[1])}`] : []),
    ];
    return `d${i} AS (SELECT time, value, tag_set_id FROM data WHERE ${where.join(" AND ")})`;
  });

  // One array parameter per column of the tag-set table; an inner join, so no group is ever null.
  if (plan.tagRows) {
    const rows = plan.tagRows;
    const names = [
      "tag_set_id",
      ...plan.dims.flatMap((dim, i) => (dim.kind === "tag" ? [dimCol(i)] : [])),
    ];
    const arrays = names.map((_, c) => `${p(rows.map((row) => row[c]!))}::int8[]`);
    ctes.push(`g AS (SELECT * FROM unnest(${arrays.join(", ")}) AS t(${names.join(", ")}))`);
  }

  const tagJoin = plan.tagRows ? " JOIN g USING (tag_set_id)" : "";
  const dimCols = plan.dims.map((_, i) => dimCol(i));
  // Without GROUP BY, SQL answers no rows with one row of nulls; like an empty bucket, it is no group.
  const groupBy = dimCols.length ? `GROUP BY ${dimCols.join(", ")}` : "HAVING count(*) > 0";
  const orderBy = dimCols.length ? `ORDER BY ${dimCols.join(", ")}` : "";

  const body = epochTimes(
    plan,
    plan.shape === "rows"
      ? rowsBody(plan, tagJoin, groupBy)
      : groupedBody(plan, tagJoin, groupBy, dimCols),
  );

  return { text: [`WITH ${ctes.join(", ")}`, body, orderBy].filter(Boolean).join("\n"), params };
}
