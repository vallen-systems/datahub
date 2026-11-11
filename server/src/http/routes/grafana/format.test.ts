import { describe, expect, test } from "vitest";
import { effectiveFormat } from "./format.ts";
import {
  QuerySpecSchema,
  type AggregationInput,
  type DimensionInput,
  type Format,
  type QuerySpec,
} from "./query.schema.ts";

// Mirrors the plugin's format.test.ts: the editor's Auto label must name the frame we build.
const AVG: AggregationInput = { column: "temp", fn: "avg" };
const MIN: AggregationInput = { column: "temp", fn: "min" };
const TIME: DimensionInput = { kind: "time" };
const RPM: DimensionInput = { kind: "field", column: "rpm" };
const LOAD: DimensionInput = { kind: "field", column: "load" };
const TAG: DimensionInput = { kind: "tag", column: "sensor" };

const spec = (dimensions: DimensionInput[], aggregations = [AVG]) =>
  QuerySpecSchema.parse({
    version: 1,
    database: "plant-1",
    table: "engine",
    dimensions,
    aggregations,
  });

describe("effectiveFormat", () => {
  test.each<[string, QuerySpec, Format]>([
    ["no dimensions", spec([]), "timeseries"],
    ["a tag alone", spec([TAG]), "timeseries"],
    ["time", spec([TIME]), "timeseries"],
    ["time and a field", spec([TIME, RPM]), "timeseries"],
    ["one field", spec([RPM]), "histogram"],
    ["one field and a tag", spec([RPM, TAG]), "histogram"],
    ["two fields", spec([RPM, LOAD]), "heatmap"],
    ["two fields and a tag", spec([RPM, LOAD, TAG]), "table"],
    ["two fields and two aggregations", spec([RPM, LOAD], [AVG, MIN]), "table"],
  ])("unpinned, %s → %s", (_, s, expected) => {
    expect(effectiveFormat(s)).toBe(expected);
  });

  test.each<[string, DimensionInput[], Format, Format]>([
    ["time and a field", [TIME, RPM], "heatmap", "heatmap"],
    ["time and a field", [TIME, RPM], "table", "table"],
    ["one field", [RPM], "table", "table"],
    // The spec outgrew the pin: the inferred format, not an error.
    ["time", [TIME], "heatmap", "timeseries"],
    ["one field", [RPM], "timeseries", "histogram"],
    ["one field", [RPM], "heatmap", "histogram"],
    ["time, a field and a tag", [TIME, RPM, TAG], "heatmap", "timeseries"],
  ])("%s pinned to %s → %s", (_, dimensions, pinned, expected) => {
    expect(effectiveFormat(spec(dimensions), pinned)).toBe(expected);
  });
});
