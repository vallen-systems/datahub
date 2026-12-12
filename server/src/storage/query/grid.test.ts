import { expect, test } from "vitest";
import { QueryTooLargeError } from "#errors.ts";
import type { EpochMicroseconds, Microseconds } from "#types.ts";
import { TIME_ORIGIN } from "../time.ts";
import { edgeDecimals, fieldGrid, gridEdge, lowered, timeGrid } from "./grid.ts";

const at = (us: number) => (TIME_ORIGIN + us) as EpochMicroseconds;

const SECOND = 1_000_000 as Microseconds;
const HOUR = (3_600 * SECOND) as Microseconds;

test("auto climbs 1-2-5 across decades, a boundary its own", () => {
  const auto = (span: number) => fieldGrid(undefined, 0, span, false).width;
  // The span over 20: 0.0015, 1, 2, 3, 60, 1e6.
  expect([auto(0.03), auto(20), auto(40), auto(60), auto(1200), auto(2e7)]).toEqual([
    0.002, 1, 2, 5, 100, 1e6,
  ]);
});

test("auto has slack for a float quotient just above a rung", () => {
  expect(fieldGrid(undefined, 0.9, 1.1, false).width).toBe(0.01);
});

test("auto aims at about 20 buckets, and the grid is the width's from 0", () => {
  expect(fieldGrid(undefined, 7, 51, false)).toEqual({ start: 5, end: 55, width: 5, count: 10 });
});

test("an asked width runs exactly; an on-grid max opens its own bucket", () => {
  expect(fieldGrid(10, 0, 100, false)).toEqual({ start: 0, end: 110, width: 10, count: 11 });
  expect(fieldGrid(3, 0, 100, false)).toMatchObject({ width: 3, count: 34 });
});

test("an integer column rounds a width up to whole, asked or auto", () => {
  expect(fieldGrid(undefined, 1, 10, true).width).toBe(1); // auto 0.5
  expect(fieldGrid(1.5, 0, 10, true).width).toBe(2);
});

test("one distinct value runs one bucket, never none", () => {
  expect(fieldGrid(undefined, 5, 5, false)).toEqual({ start: 5, end: 6, width: 1, count: 1 });
  expect(fieldGrid(10, 5, 5, false)).toEqual({ start: 0, end: 10, width: 10, count: 1 });
});

test("edges are exact on a decimal grid", () => {
  const grid = fieldGrid(0.1, 0.1, 0.4, false);
  expect(grid).toEqual({ start: 0.1, end: 0.5, width: 0.1, count: 4 });
  expect(gridEdge(grid, 2)).toBe(0.3);
  expect(edgeDecimals(grid)).toBe(1);
});

test("edges are exact at negatives and far from the origin", () => {
  const grid = fieldGrid(0.1, -0.35, 0, false);
  expect(grid.start).toBe(-0.4);
  expect(gridEdge(grid, 1)).toBe(-0.3);
  expect(gridEdge({ start: 0, end: 0.1, width: 0.1, count: 1 }, 1_000_003)).toBe(100_000.3);
});

test("a min or max one tolerance below an edge stays inside the scan's bounds", () => {
  for (const [min, max] of [
    [-0.1, 0.2999999],
    [-255.7000001, 0],
  ] as const) {
    const [lo, hi] = lowered(fieldGrid(0.1, min, max, false));
    expect(min).toBeGreaterThanOrEqual(lo);
    expect(max).toBeLessThan(hi);
  }
});

test("a grid over 1e9 buckets from 0 is refused", () => {
  // The far edge sits 5e8 + 1 buckets from 0, then 1e9 + 1.
  expect(fieldGrid(2e-8, 10, 10, false).count).toBe(1);
  expect(() => fieldGrid(1e-8, 10, 10, false)).toThrow(QueryTooLargeError);
});

test("a time range off the grid snaps out to the origin's grid", () => {
  expect(timeGrid(10 as Microseconds, at(5), at(25))).toEqual({
    start: TIME_ORIGIN,
    end: TIME_ORIGIN + 30,
    width: 10,
    count: 3,
  });
});

test("an on-grid time range ends on its last edge, with no phantom bucket", () => {
  expect(timeGrid(HOUR, at(0), at(2 * HOUR))).toEqual({
    start: TIME_ORIGIN,
    end: TIME_ORIGIN + 2 * HOUR,
    width: HOUR,
    count: 2,
  });
});
