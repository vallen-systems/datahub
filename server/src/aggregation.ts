import { IncompatibleAggregateFnError, UnknownAggregateFnError } from "./errors.ts";
import type { FieldType } from "./types.ts";

export const AGGREGATE_FNS = [
  "count",
  "min",
  "max",
  "sum",
  "avg",
  "var",
  "stddev",
  "first",
  "last",
] as const;
export type AggregateFn = (typeof AGGREGATE_FNS)[number];

/** Parse, don't cast: a name from outside the server is a claim until checked. */
export function parseAggregateFn(raw: string): AggregateFn {
  const fn = AGGREGATE_FNS.find((candidate) => candidate === raw);
  if (fn === undefined) throw new UnknownAggregateFnError(raw);
  return fn;
}

/**
 * The stored spelling of `Column.preAggregateFn`: `NULL` is raw, anything else is checked.
 * The only source of a pre-aggregate: a column name like `min(A)` is never parsed.
 */
export function parsePreAggregateFn(raw: string | null): AggregateFn | undefined {
  return raw === null ? undefined : parseAggregateFn(raw);
}

/**
 * How a stored pre-aggregate combines when several of its windows land in one query bin.
 * `count` sums, because `count(count)` counts windows. `avg`, `var` and `stddev` average their
 * windows unweighted — the wire carries no sample counts to weight by — so they are exact only
 * for equal-sized windows. `var` and `stddev` also see within-window spread alone, understating
 * whenever the window means drift.
 */
const REAGGREGATE: Record<AggregateFn, AggregateFn> = {
  count: "sum",
  min: "min",
  max: "max",
  sum: "sum",
  avg: "avg",
  var: "avg",
  stddev: "avg",
  first: "first",
  last: "last",
};

/**
 * Values aggregated by `min` can only answer questions about minima, so a mismatch is refused
 * rather than returning a plausible number that means nothing.
 */
export function resolveAggregateFn(fn: AggregateFn, preAggregateFn?: AggregateFn): AggregateFn {
  if (preAggregateFn === undefined) return fn;
  if (fn !== preAggregateFn) throw new IncompatibleAggregateFnError(fn, preAggregateFn);
  return REAGGREGATE[preAggregateFn];
}

const SINGLE_SYMBOL_UNIT = /^[\p{L}°]+$/u; // Unicode letters and °, e.g. °C, dB, µm

/** The unit of `fn` over a quantity in `unit`: `count` has none, `var` squares it, the rest keep it. */
export function aggregateUnit(fn: AggregateFn | undefined, unit?: string): string | undefined {
  if (fn === "count") return undefined;
  if (fn !== "var" || unit === undefined) return unit;
  return SINGLE_SYMBOL_UNIT.test(unit) ? `${unit}^2` : `(${unit})^2`;
}

/** The type of `fn` over values of `type`: picks keep it, counts and integer sums widen to 64 bits. */
export function aggregateType(fn: AggregateFn, type: FieldType): FieldType {
  switch (fn) {
    case "min":
    case "max":
    case "first":
    case "last":
      return type;
    case "count":
      return "int64";
    case "sum":
      if (type === "float32" || type === "float64") return "float64";
      return type.startsWith("uint") ? "uint64" : "int64";
    case "avg":
    case "var":
    case "stddev":
      return "float64";
  }
}
