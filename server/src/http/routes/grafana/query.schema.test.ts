import { describe, expect, test } from "vitest";
import { QueryRequestSchema } from "./query.schema.ts";

const SPEC = {
  version: 1,
  database: "plant-a",
  table: "engine",
  aggregations: [{ column: "temp", fn: "avg" }],
};

const RANGE = { from: "2024-01-01T00:00:00Z", to: "2024-01-02T00:00:00Z" };

const accepts = (spec: object, envelope: object = {}) =>
  QueryRequestSchema.safeParse({
    spec: { ...SPEC, ...spec },
    range: RANGE,
    intervalMs: 1000,
    ...envelope,
  }).success;

describe("QueryRequestSchema", () => {
  test("decodes the range to Instants", () => {
    const parsed = QueryRequestSchema.parse({ spec: SPEC, range: RANGE, intervalMs: 1000 });
    expect(parsed.range.from).toStrictEqual(Temporal.Instant.from(RANGE.from));
    expect(parsed.range.to).toStrictEqual(Temporal.Instant.from(RANGE.to));
  });

  test("version is 1, aggregations 1 to 16, dimensions at most 8", () => {
    const agg = (i: number) => ({ column: `c${i}`, fn: "avg" });
    expect(accepts({ version: 2 })).toBe(false);
    expect(accepts({ aggregations: [] })).toBe(false);
    expect(accepts({ aggregations: Array.from({ length: 16 }, (_, i) => agg(i)) })).toBe(true);
    expect(accepts({ aggregations: Array.from({ length: 17 }, (_, i) => agg(i)) })).toBe(false);
    const tag = (i: number) => ({ kind: "tag", column: `t${i}` });
    expect(accepts({ dimensions: Array.from({ length: 9 }, (_, i) => tag(i)) })).toBe(false);
  });

  test("at most one time dimension, and at most two fields, one beside a time", () => {
    const time = { kind: "time" };
    const rpm = { kind: "field", column: "rpm" };
    const load = { kind: "field", column: "load" };
    expect(accepts({ dimensions: [time, time] })).toBe(false);
    expect(accepts({ dimensions: [rpm, load] })).toBe(true);
    expect(accepts({ dimensions: [time, rpm] })).toBe(true);
    expect(accepts({ dimensions: [time, rpm, load] })).toBe(false);
  });

  test("a column takes part in only one dimension", () => {
    expect(
      accepts({
        dimensions: [
          { kind: "field", column: "rpm" },
          { kind: "field", column: "rpm" },
        ],
      }),
    ).toBe(false);
  });

  test("two aggregations may not share a column and a function", () => {
    const avg = { column: "temp", fn: "avg" };
    expect(accepts({ aggregations: [avg, { column: "temp", fn: "max" }] })).toBe(true);
    expect(accepts({ aggregations: [avg, avg] })).toBe(false);
  });

  test("a field asks a positive width or nothing; time asks nothing", () => {
    const rpm = { kind: "field", column: "rpm" };
    const field = (buckets: object) => ({ dimensions: [{ ...rpm, buckets }] });
    expect(accepts({ dimensions: [rpm] })).toBe(true);
    expect(accepts(field({ width: 0.1 }))).toBe(true);
    expect(accepts(field({ width: 0 }))).toBe(false);
    expect(accepts({ dimensions: [{ kind: "time", buckets: { width: 1000 } }] })).toBe(false);
  });

  test("a tag filter value is a non-empty string, or a non-empty list of them", () => {
    const tags = (value: unknown) => ({ filters: { tags: { sensor: value } } });
    expect(accepts(tags("s1"))).toBe(true);
    expect(accepts(tags(["s1", "s2"]))).toBe(true);
    expect(accepts(tags(""))).toBe(false);
    expect(accepts(tags([]))).toBe(false);
    expect(accepts(tags(["s1", ""]))).toBe(false);
  });

  test("the envelope: the range runs forward and intervalMs is a positive integer", () => {
    expect(accepts({}, { range: { from: RANGE.to, to: RANGE.from } })).toBe(false);
    expect(accepts({}, { intervalMs: undefined })).toBe(false);
    expect(accepts({}, { intervalMs: 0 })).toBe(false);
    expect(accepts({}, { intervalMs: 1.5 })).toBe(false);
  });

  test("view is optional and names a known format", () => {
    expect(accepts({}, { view: {} })).toBe(true);
    expect(accepts({}, { view: { format: "heatmap" } })).toBe(true);
    expect(accepts({}, { view: { format: "logs" } })).toBe(false);
  });

  test("refuses an unknown key anywhere: a persisted typo is silence for years", () => {
    expect(accepts({ type: "timeseries" })).toBe(false);
    expect(accepts({ dimensions: [{ kind: "field", column: "rpm", buckets: { widht: 1 } }] })).toBe(
      false,
    );
    expect(accepts({}, { view: { fromat: "heatmap" } })).toBe(false);
  });
});
