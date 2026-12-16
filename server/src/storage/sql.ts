// Pure builders of SQL text, shared by exports and Grafana queries; nothing here runs a query.
import assert from "node:assert/strict";
import type { AggregateFn } from "#aggregation.ts";
import type { EpochMicroseconds, Microseconds } from "#types.ts";

/** TimescaleDB's `time_bucket` origin, so a weekly bucket starts on a Monday: 2000-01-03T00:00:00Z. */
export const TIME_ORIGIN = 946_857_600_000_000 as EpochMicroseconds;

/** The same origin, spelled for SQL: `time_bucket` takes a timestamptz. */
const TIME_ORIGIN_ISO = "2000-01-03T00:00:00Z";

/** The bucket of `time`, `width` µs from `TIME_ORIGIN`. A literal width: TimescaleDB plans on it. */
export function timeBucketExpr(width: Microseconds): string {
  // Finite, so it cannot inject.
  assert(Number.isFinite(width) && width > 0, `Invalid bucket width: ${width}`);
  return `time_bucket('${width} microseconds'::interval, time, '${TIME_ORIGIN_ISO}'::timestamptz)`;
}

/** A timestamptz as epoch µs, exact below 2^53. Via int8: a direct numeric-to-float8 cast is slower. */
export function epochMicrosExpr(expr: string): string {
  return `(EXTRACT(EPOCH FROM ${expr}) * 1000000)::int8::float8`;
}

/**
 * `fn` over `value`; `filter`: aggregate only rows matching it.
 * first/last order by `time`; equal times, only possible across tag sets, pick arbitrarily.
 */
export function aggregateExpr(fn: AggregateFn, value: string, filter?: string): string {
  const where = filter ? ` FILTER (WHERE ${filter})` : "";
  switch (fn) {
    case "count":
      return `count(${value})${where}::float8`;
    case "var":
      return `variance(${value})${where}`;
    case "first":
    case "last":
      return `${fn}(${value}, time)${where}`;
    case "min":
    case "max":
    case "sum":
    case "avg":
    case "stddev":
      return `${fn}(${value})${where}`;
  }
}
