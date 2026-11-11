import { QueryTooLargeError } from "#errors.ts";
import type { EpochMicroseconds, Microseconds } from "#types.ts";
import type { Grid } from "./types.ts";

/** TimescaleDB's `time_bucket` origin, so a weekly bucket starts on a Monday: 2000-01-03T00:00:00Z. */
export const TIME_ORIGIN = 946_857_600_000_000 as EpochMicroseconds;

/** The same origin, spelled for SQL: `time_bucket` takes a timestamptz. */
export const TIME_ORIGIN_ISO = "2000-01-03T00:00:00Z";

/** Grafana's heatmap default: an unset field width aims at about this many buckets. */
const DEFAULT_FIELD_BUCKETS = 20;

/** Buckets between 0 and a field grid's far edge; beyond it the edge tolerance misses float error. */
const MAX_OFFSET = 1e9;

/**
 * The smallest 1, 2, 5 × 10^k at or above `raw`, with slack for float quotients:
 * `(1.1 − 0.9) / 20` is `0.010000000000000004`, which is 0.01, not 0.02.
 */
function nice125(raw: number): number {
  const k = Math.floor(Math.log10(raw));
  for (const mantissa of [1, 2, 5]) {
    // The literal, not `mantissa * 10 ** k`: `2e-3` is the shortest double for the decimal.
    const step = Number(`${mantissa}e${k}`);
    if (step * (1 + 1e-9) >= raw) return step;
  }
  return Number(`1e${k + 1}`);
}

/** Decimal places of the shortest round-trip string, exponent form included: `1e-7` is 7. */
function decimals(x: number): number {
  const [mantissa, exponent] = String(x).split("e");
  return Math.max(0, (mantissa!.split(".")[1]?.length ?? 0) - Number(exponent ?? 0));
}

/**
 * The `n`th grid point from `origin`, in scaled integers, so `0.1 + 2·0.1` is `0.3` rather than
 * `0.30000000000000004`. Exact while the scaled values stay under 2^53.
 */
function edge(origin: number, width: number, n: number): number {
  const scale = 10 ** Math.max(decimals(origin), decimals(width));
  return (Math.round(origin * scale) + n * Math.round(width * scale)) / scale;
}

/** The lower edge of bucket `i`. Decode and labels share it, so both agree on an edge. */
export function gridEdge(grid: Grid, i: number): number {
  return edge(grid.start, grid.width, i);
}

/** Decimal places every edge of the grid needs, for a label that reads as the number it is. */
export function edgeDecimals(grid: Grid): number {
  return Math.max(decimals(grid.start), decimals(grid.width));
}

/**
 * A millionth of a bucket: a value on an edge, or float-rounded just below it, lands in the upper
 * bucket. Above float error while `|bound| / width` stays under ~4.5e9, below any data resolution.
 */
const tolerance = (width: number): number => width / 1e6;

/** The grid's bounds lowered by the tolerance: `width_bucket`'s and the scan predicate's. */
export function lowered(grid: Grid): [number, number] {
  const d = tolerance(grid.width);
  return [grid.start - d, grid.end - d];
}

/**
 * The buckets of `width` µs from `TIME_ORIGIN` covering `[from, to)`. No tolerance: integer µs
 * are exact, and `+d` at a width over 1 s would lift an on-grid `to − 1` into a phantom bucket.
 */
export function timeGrid(
  width: Microseconds,
  from: EpochMicroseconds,
  to: EpochMicroseconds,
): Grid {
  const first = Math.floor((from - TIME_ORIGIN) / width);
  const last = Math.floor((to - 1 - TIME_ORIGIN) / width);
  const start = TIME_ORIGIN + first * width;
  const count = last - first + 1;
  return { start, end: start + count * width, width, count };
}

/**
 * The buckets from 0 covering the data's `[min, max]`, an on-grid `max` in its own. Unset, the
 * width is nice for about `DEFAULT_FIELD_BUCKETS`. On an integer column it rounds up to whole: a
 * fractional width combs (0.5) or aliases (1.5).
 */
export function fieldGrid(
  asked: number | undefined,
  min: number,
  max: number,
  integer: boolean,
): Grid {
  let width = asked ?? (max === min ? 1 : nice125((max - min) / DEFAULT_FIELD_BUCKETS));
  if (integer) width = Math.ceil(width);

  const d = tolerance(width);
  const bucketOf = (v: number) => Math.floor((v + d) / width);
  let first = bucketOf(min);
  let last = bucketOf(max);
  // bucketOf and the scan's lowered bounds round apart by an ulp at `k·width − d`.
  if (min < edge(0, width, first) - d) first--;
  if (max >= edge(0, width, last + 1) - d) last++;
  if (Math.max(Math.abs(first), Math.abs(last + 1)) > MAX_OFFSET) {
    throw new QueryTooLargeError(
      `Field values over ${MAX_OFFSET} buckets of ${width} from 0; values this large need a wider field bucket`,
    );
  }
  return {
    start: edge(0, width, first),
    end: edge(0, width, last + 1),
    width,
    count: last - first + 1,
  };
}
