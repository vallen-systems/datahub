import type { AggregateFn } from "#aggregation.ts";
import type { ColumnId, TagSetId } from "../types.ts";
import type { ResolvedQuery } from "./resolve.ts";
import type { Grid, TimeRange } from "./types.ts";

/** The functions that merge from per-set partials; `perSetAgg` in render.ts spells them. */
const PER_SET_FNS: ReadonlySet<AggregateFn> = new Set(["count", "min", "max", "sum", "avg"]);

export type SqlPlan = {
  range: TimeRange;
  /** "rows": a field dimension correlates columns, so raw rows join before they group. */
  shape: "rows" | "grouped";
  /** In join order; `scans[0]` drives. Referenced by index. */
  scans: Scan[];
  /** One qual on every scan. Absent under `everyTagSet`: `column_id` already selects its sets. */
  tagSetIds?: TagSetId[];
  /** dims[i] renders as column dim{i}. */
  dims: DimExpr[];
  /** aggs[i] renders as column agg{i}. */
  aggs: AggExpr[];
  /** One row per participating tag set: its id, then its group index per tag dimension. */
  tagRows?: number[][];
};

type Scan = {
  column: ColumnId;
  /** A field dimension's grid; a scan that carries it is required, INNER. */
  grid?: Grid;
  /** Under a tag breakout: aggregate per tag set, then merge the partials per group. */
  perSet?: boolean;
};

export type DimExpr =
  | { kind: "time"; grid: Grid }
  /** The grid is the scan's. */
  | { kind: "field"; scan: number }
  /** The group index comes from the tag-set join, so the column needs no expression. */
  | { kind: "tag" };

export type AggExpr = {
  /** Reaggregation-resolved: a stored count arrives as "sum". */
  fn: AggregateFn;
  scan: number;
};

/**
 * Plan a resolved query. Pure: every decision (scan sharing, the shape, the join kinds,
 * reaggregation) is made here and `renderSql` only spells it out.
 */
export function planQuery(resolved: ResolvedQuery): SqlPlan {
  const { everyTagSet, range, tagSets } = resolved;
  const tagSetIds = everyTagSet ? undefined : tagSets.map((set) => set.id);

  // One scan per field column named; a field dimension and its aggregations share it.
  const scans: Scan[] = [];
  const scanFor = (column: ColumnId, grid?: Grid): number => {
    let i = scans.findIndex((scan) => scan.column === column);
    if (i === -1) i = scans.push({ column }) - 1;
    if (grid) scans[i]!.grid = grid;
    return i;
  };

  const dims = resolved.dimensions.map((dim): DimExpr => {
    switch (dim.kind) {
      case "time":
        return { kind: "time", grid: dim.grid };
      case "tag":
        return { kind: "tag" };
      case "field":
        // `answersEmpty` refused a field dimension without a grid before the planner ran.
        return { kind: "field", scan: scanFor(dim.columnId, dim.grid!) };
    }
  });

  const aggs = resolved.aggregations.map((agg): AggExpr => ({
    fn: agg.sqlFn,
    scan: scanFor(agg.columnId),
  }));

  // Per tag dimension, each set's group index; a set is in exactly one group of each.
  const indexOf = resolved.dimensions.flatMap((dim) =>
    dim.kind === "tag"
      ? [new Map(dim.groups.flatMap((group, i) => group.tagSetIds.map((id) => [id, i])))]
      : [],
  );
  const tagRows =
    indexOf.length === 0
      ? undefined
      : tagSets.map((set) => [set.id, ...indexOf.map((index) => index.get(set.id)!)]);

  // Only a field dimension makes a scan required, and dimensions are planned before aggregations,
  // so required scans already lead: `scans[0]` drives the join and the rest LEFT JOIN onto it.
  const shape = scans.some((scan) => scan.grid) ? "rows" : "grouped";

  // Joining partials instead of raw rows to `g` lets TimescaleDB vectorize the scan.
  if (shape === "grouped" && tagRows) {
    scans.forEach((scan, s) => {
      scan.perSet = aggs.every((agg) => agg.scan !== s || PER_SET_FNS.has(agg.fn));
    });
  }
  return { range, shape, scans, tagSetIds, dims, aggs, tagRows };
}
