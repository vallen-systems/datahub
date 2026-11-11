import type { AggregateFn } from "#aggregation.ts";
import type { Column, ColumnName } from "#types.ts";

export const ABS_DATE_TIME_ID = "AbsDateTime";
export const VJSON_ABS_DATE_TIME = {
  type: "dateTime" as const,
  descr: "Absolute time, ISO8601, UTC zulu zone",
};

export const DELTA_T_FN = "deltaT";
/** What this wire calls the column. */
export const DELTA_T_WIRE = `${DELTA_T_FN}()`;
/**
 * How it is stored: an unlinked column, under a prefix no client can spell. No attribute backs
 * it, so the edge states type and unit itself.
 */
export const DELTA_T_COLUMN: Column = {
  kind: "field",
  name: "_deltaT" as ColumnName,
  type: "float64",
  unit: "s",
};

/**
 * How each aggregate function is spelled on the wire. Total over `AggregateFn`, so a tenth
 * function cannot join the vocabulary without someone deciding its spelling.
 */
export const STAT_FNS = {
  count: "nbVals",
  min: "min",
  max: "max",
  sum: "sum",
  avg: "avg",
  var: "var",
  stddev: "stdDev",
  first: "first",
  last: "last",
} as const satisfies Record<AggregateFn, string>;
