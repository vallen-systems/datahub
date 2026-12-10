import { describe, expect, test } from "vitest";
import type { AggregateFn } from "#aggregation.ts";
import type {
  AggregationResult,
  DimensionResult,
  Grid,
  Query,
  QueryResult,
  TagFilter,
} from "#storage/index.ts";
import { columnFrom } from "#test-utils.ts";
import type {
  ColumnName,
  EpochMicroseconds,
  FieldColumn,
  DatabaseName,
  TableName,
} from "#types.ts";
import { JsonFrameBuilder, buildFrames } from "./frames.ts";
import type { Format } from "./query.schema.ts";

const HOUR = 3_600_000_000;
const T0 = 1_704_067_200_000_000 as EpochMicroseconds;
const T1 = (T0 + HOUR) as EpochMicroseconds;

const TIME_GRID = { start: T0, end: T0 + 2 * HOUR, width: HOUR, count: 2 };
const RPM_GRID = { start: 0, end: 1000, width: 500, count: 2 };
const LOAD_GRID = { start: 0, end: 100, width: 50, count: 2 };
/** Three buckets, so a dense frame has one the result omitted between two it held. */
const RPM3 = { start: 0, end: 1500, width: 500, count: 3 };

const time = (values: number[]): DimensionResult => ({
  kind: "time",
  grid: TIME_GRID,
  values: values as EpochMicroseconds[],
});
const TEMP = columnFrom("temp");
const RPM = columnFrom("rpm");
const LOAD = columnFrom("load");

const field = (column: FieldColumn, grid: Grid | null, values: number[]): DimensionResult => ({
  kind: "field",
  column,
  grid,
  values,
});
const tag = (values: string[]): DimensionResult => ({
  kind: "tag",
  column: { kind: "tag", name: "sensor" as ColumnName, type: "string" },
  values,
});
const agg = (
  column: FieldColumn,
  fn: AggregateFn,
  values: (number | null)[],
): AggregationResult => ({ column, fn, values });

const query = (tags: TagFilter = {}): Query => ({
  database: "plant-1" as DatabaseName,
  table: "engine" as TableName,
  range: {
    from: Temporal.Instant.from("2024-01-01T00:00:00Z"),
    to: Temporal.Instant.from("2024-01-01T02:00:00Z"),
  },
  filters: { tags },
  dimensions: [],
  aggregations: [],
});

const frames = (
  result: Omit<QueryResult, "stats">,
  format: Format = "timeseries",
  tags?: TagFilter,
) => buildFrames({ ...result, stats: { points: 0 } }, query(tags), format);

/** The one frame a result builds, asserting there is only one. */
const frame = (
  result: Omit<QueryResult, "stats">,
  format: Format = "timeseries",
  tags?: TagFilter,
) => {
  const built = frames(result, format, tags);
  expect(built).toHaveLength(1);
  return built[0]!;
};

const MULTI = { type: "timeseries-multi", typeVersion: [0, 1] };
const NUMERIC = { type: "numeric-multi", typeVersion: [0, 1] };

const TIME_FIELD = {
  name: "time",
  type: "time",
  typeInfo: { frame: "time.Time", nullable: false },
};

const numberField = (
  name: string,
  extra: { config?: object; labels?: object } = {},
): Record<string, unknown> => ({
  name,
  type: "number",
  typeInfo: { frame: "float64", nullable: true },
  ...extra,
});

describe("JsonFrameBuilder", () => {
  test("rejects mismatched field lengths", () => {
    const b = new JsonFrameBuilder();
    b.addNumber("a", [1, 2, 3]);
    expect(() => b.addNumber("b", [1, 2])).toThrow(/length 2 ≠ frame length 3/);
  });

  test("splits epoch microseconds into milliseconds and a nanosecond remainder", () => {
    const b = new JsonFrameBuilder();
    b.addTime("time", [1_704_067_200_123_456 as EpochMicroseconds]);
    b.addNumber("v", [1]);
    expect(b.toJSON().data).toEqual({
      values: [[1_704_067_200_123], [1]],
      nanos: [[456_000], null],
    });
  });

  test("omits nanos when no timestamp has a sub-millisecond remainder", () => {
    const b = new JsonFrameBuilder();
    b.addTime("time", [T0]);
    expect(Object.keys(b.toJSON().data)).toEqual(["values"]);
  });

  test("serializes schema before data and values before nanos", () => {
    // Go's streaming reader depends on both orders; see toJSON.
    const b = new JsonFrameBuilder();
    b.addTime("time", [1_704_067_200_123_456 as EpochMicroseconds]);
    const json = JSON.stringify(b.toJSON());
    expect(json.indexOf('"schema"')).toBeLessThan(json.indexOf('"data"'));
    expect(json.indexOf('"values"')).toBeLessThan(json.indexOf('"nanos"'));
  });
});

// One test per row of server/docs/query-model.md's format table, at its inferred format.
describe("buildFrames", () => {
  test("no dimension: one numeric-multi frame per aggregation, grids on the first", () => {
    expect(
      frames({
        dimensions: [],
        aggregations: [agg(TEMP, "avg", [25.5]), agg(RPM, "avg", [900])],
      }),
    ).toEqual([
      {
        schema: {
          meta: { ...NUMERIC, custom: { grids: [] } },
          fields: [numberField("avg(temp)", { config: { displayNameFromDS: "avg(temp)" } })],
        },
        data: { values: [[25.5]] },
      },
      {
        schema: {
          meta: NUMERIC,
          fields: [numberField("avg(rpm)", { config: { displayNameFromDS: "avg(rpm)" } })],
        },
        data: { values: [[900]] },
      },
    ]);
  });

  test("a single-valued filter entry labels every field", () => {
    const result = { dimensions: [], aggregations: [agg(TEMP, "avg", [25.5])] };
    const labels = { sensor: "s1" };
    expect(frame(result, "timeseries", { sensor: "s1" }).schema.fields[0]!.labels).toEqual(labels);
    // A list varies across the frame, so it names no instance.
    expect(
      frame(result, "timeseries", { sensor: ["s1", "s2"] }).schema.fields[0]!.labels,
    ).toBeUndefined();
  });

  test("[tag]: one numeric-multi frame per tag value", () => {
    expect(
      frames({
        dimensions: [tag(["s1", "s2"])],
        aggregations: [agg(TEMP, "avg", [25.5, 30])],
      }),
    ).toEqual([
      {
        schema: {
          meta: { ...NUMERIC, custom: { grids: [null] } },
          fields: [numberField("avg(temp)", { labels: { sensor: "s1" } })],
        },
        data: { values: [[25.5]] },
      },
      {
        schema: { meta: NUMERIC, fields: [numberField("avg(temp)", { labels: { sensor: "s2" } })] },
        data: { values: [[30]] },
      },
    ]);
  });

  test("[time]: one timeseries-multi frame per aggregation, grids on the first", () => {
    expect(
      frames({
        dimensions: [time([T0, T1])],
        aggregations: [agg(TEMP, "avg", [1, 2]), agg(RPM, "avg", [10, 20])],
      }),
    ).toEqual([
      {
        schema: {
          meta: { ...MULTI, custom: { grids: [TIME_GRID] } },
          fields: [
            TIME_FIELD,
            numberField("avg(temp)", { config: { displayNameFromDS: "avg(temp)" } }),
          ],
        },
        data: {
          values: [
            [T0 / 1000, T1 / 1000],
            [1, 2],
          ],
        },
      },
      {
        schema: {
          meta: MULTI,
          fields: [
            TIME_FIELD,
            numberField("avg(rpm)", { config: { displayNameFromDS: "avg(rpm)" } }),
          ],
        },
        data: {
          values: [
            [T0 / 1000, T1 / 1000],
            [10, 20],
          ],
        },
      },
    ]);
  });

  test("[time, tag]: a frame per tag value, only its own rows, a null value kept", () => {
    // s1 has a group at T0 whose value is null, so it keeps the row; s2 has no group at T1.
    expect(
      frames({
        dimensions: [time([T0, T0, T1]), tag(["s1", "s2", "s1"])],
        aggregations: [agg(TEMP, "stddev", [null, 2, 3])],
      }).map((f) => [f.schema.fields[1]!.labels, f.data.values]),
    ).toEqual([
      [
        { sensor: "s1" },
        [
          [T0 / 1000, T1 / 1000],
          [null, 3],
        ],
      ],
      [{ sensor: "s2" }, [[T0 / 1000], [2]]],
    ]);
  });

  test("[time, field]: a frame per bucket, labelled by its lower edge", () => {
    expect(
      frames({
        dimensions: [time([T0, T0, T1]), field(RPM, RPM_GRID, [0, 500, 0])],
        aggregations: [agg(TEMP, "avg", [1, 2, 3])],
      }).map((f) => [f.schema.fields[1]!.labels, f.data.values]),
    ).toEqual([
      [
        { rpm: "0" },
        [
          [T0 / 1000, T1 / 1000],
          [1, 3],
        ],
      ],
      [{ rpm: "500" }, [[T0 / 1000], [2]]],
    ]);
  });

  test.each([
    ["[time]", [time([])], MULTI, [TIME_GRID]],
    ["[time, tag]", [time([]), tag([])], MULTI, [TIME_GRID, null]],
    ["[tag]", [tag([])], NUMERIC, [null]],
    ["[]", [], NUMERIC, []],
  ])("%s with no groups: one typed frame with no fields", (_, dimensions, type, grids) => {
    expect(frame({ dimensions, aggregations: [agg(TEMP, "avg", [])] })).toEqual({
      schema: { meta: { ...type, custom: { grids } }, fields: [] },
      data: { values: [] },
    });
  });

  test("[time, tag] pinned to table: one untyped wide frame, null where a group is missing", () => {
    expect(
      frame(
        {
          dimensions: [time([T0, T0, T1]), tag(["s1", "s2", "s1"])],
          aggregations: [agg(TEMP, "avg", [1, 2, 3])],
        },
        "table",
      ),
    ).toEqual({
      schema: {
        meta: { preferredVisualisationType: "table", custom: { grids: [TIME_GRID, null] } },
        fields: [
          TIME_FIELD,
          numberField("avg(temp)", { labels: { sensor: "s1" } }),
          numberField("avg(temp)", { labels: { sensor: "s2" } }),
        ],
      },
      data: {
        values: [
          [T0 / 1000, T1 / 1000],
          [1, 3],
          [2, null],
        ],
      },
    });
  });

  test("[field, field] with two aggregations: a table, both bucket columns as rows", () => {
    expect(
      frame(
        {
          dimensions: [field(RPM, RPM_GRID, [0, 0, 500]), field(LOAD, LOAD_GRID, [0, 50, 0])],
          aggregations: [agg(TEMP, "avg", [1, 2, 3]), agg(TEMP, "max", [4, 5, 6])],
        },
        "table",
      ),
    ).toEqual({
      schema: {
        meta: { preferredVisualisationType: "table", custom: { grids: [RPM_GRID, LOAD_GRID] } },
        fields: [
          numberField("rpm"),
          numberField("load"),
          numberField("avg(temp)", { config: { displayNameFromDS: "avg(temp)" } }),
          numberField("max(temp)", { config: { displayNameFromDS: "max(temp)" } }),
        ],
      },
      data: {
        values: [
          [0, 0, 500],
          [0, 50, 0],
          [1, 2, 3],
          [4, 5, 6],
        ],
      },
    });
  });

  test("an edge label reads as the number it is, never 0.30000000000000004", () => {
    const grid = { start: 0, end: 1, width: 0.1, count: 10 };
    const fields = frame({
      dimensions: [time([T0]), field(RPM, grid, [0.3])],
      aggregations: [agg(TEMP, "avg", [1])],
    }).schema.fields;
    expect(fields[1]!.labels).toEqual({ rpm: "0.3" });
  });

  test("rows sort ascending even when the spec puts a tag before time", () => {
    const values = frame({
      dimensions: [tag(["s1", "s1"]), time([T1, T0])],
      aggregations: [agg(TEMP, "avg", [2, 1])],
    }).data.values;
    expect(values).toEqual([
      [T0 / 1000, T1 / 1000],
      [1, 2],
    ]);
  });

  test("frames follow the group order, not whichever group holds the earliest row", () => {
    const built = frames({
      dimensions: [time([T0, T1, T1]), tag(["s2", "s1", "s2"])],
      aggregations: [agg(TEMP, "avg", [1, 2, 3])],
    });
    expect(built.map((f) => f.schema.fields[1]!.labels)).toEqual([
      { sensor: "s1" },
      { sensor: "s2" },
    ]);
  });

  test("series scale with the groups present, not the product of tag values", () => {
    const sets = Array.from({ length: 1000 }, (_, i) => `s${i}`);
    const built = frames({
      dimensions: [time(sets.map(() => T0)), tag(sets), tag(sets), tag(sets)],
      aggregations: [
        agg(
          TEMP,
          "avg",
          sets.map(() => 1),
        ),
      ],
    });
    expect(built).toHaveLength(1000);
  });
});

describe("buildFrames — histogram", () => {
  test("densifies over the grid, keeping the empty buckets the result omitted", () => {
    expect(
      frame(
        {
          dimensions: [field(RPM, RPM3, [0, 1000])],
          aggregations: [agg(RPM, "count", [5, 7])],
        },
        "histogram",
      ),
    ).toEqual({
      schema: {
        meta: {
          type: "histogram",
          preferredVisualisationPluginId: "histogram",
          custom: { grids: [RPM3] },
        },
        fields: [
          numberField("xMin"),
          numberField("xMax"),
          numberField("count(rpm)", { config: { displayNameFromDS: "count(rpm)" } }),
        ],
      },
      data: {
        values: [
          [0, 500, 1000],
          [500, 1000, 1500],
          [5, null, 7],
        ],
      },
    });
  });

  test("[field, tag]: a field per tag value over the dense rows", () => {
    expect(
      frame(
        {
          dimensions: [field(RPM, RPM3, [0, 0, 1000]), tag(["s1", "s2", "s1"])],
          aggregations: [agg(RPM, "count", [1, 2, 3])],
        },
        "histogram",
      ),
    ).toEqual({
      schema: {
        meta: {
          type: "histogram",
          preferredVisualisationPluginId: "histogram",
          custom: { grids: [RPM3, null] },
        },
        fields: [
          numberField("xMin"),
          numberField("xMax"),
          numberField("count(rpm)", { labels: { sensor: "s1" } }),
          numberField("count(rpm)", { labels: { sensor: "s2" } }),
        ],
      },
      data: {
        values: [
          [0, 500, 1000],
          [500, 1000, 1500],
          [1, null, 3],
          [2, null, null],
        ],
      },
    });
  });

  test("places each value of a decimal grid in its own bucket", () => {
    const grid = { start: 0.1, end: 0.4, width: 0.1, count: 3 };
    const values = frame(
      {
        dimensions: [field(RPM, grid, [0.1, 0.2, 0.3])],
        aggregations: [agg(RPM, "count", [1, 2, 3])],
      },
      "histogram",
    ).data.values;
    expect(values).toEqual([
      [0.1, 0.2, 0.3],
      [0.2, 0.3, 0.4],
      [1, 2, 3],
    ]);
  });

  test("no grid, no data in range: the same fields, no rows", () => {
    expect(
      frame(
        { dimensions: [field(RPM, null, [])], aggregations: [agg(RPM, "count", [])] },
        "histogram",
      ).data.values,
    ).toEqual([[], [], []]);
  });
});

describe("buildFrames — heatmap", () => {
  test("[time, field]: one cell per time × bucket, x-major, time on x", () => {
    const result = {
      dimensions: [time([T0, T1, T0]), field(RPM, RPM3, [0, 0, 500])],
      aggregations: [agg(RPM, "count", [5, 6, 7])],
    };
    const json = frames(result, "heatmap")[0]!;
    expect(json).toEqual({
      schema: {
        meta: {
          type: "heatmap-cells",
          preferredVisualisationPluginId: "heatmap",
          custom: { grids: [TIME_GRID, RPM3] },
        },
        fields: [
          { name: "xMin", type: "time", typeInfo: { frame: "time.Time", nullable: false } },
          numberField("yMin"),
          numberField("count(rpm)"),
        ],
      },
      data: {
        values: [
          [T0, T0, T0, T1, T1, T1].map((t) => t / 1000),
          [0, 500, 1000, 0, 500, 1000],
          [5, 7, null, 6, null, null],
        ],
      },
    });
    // Time stays on x when the spec lists it second.
    const reversed = { ...result, dimensions: [...result.dimensions].reverse() };
    expect(frames(reversed, "heatmap")[0]!.data).toEqual(json.data);
  });

  test("[field, field]: both axes densified, the first field on x", () => {
    const values = frames(
      {
        dimensions: [field(RPM, RPM3, [0, 1000]), field(LOAD, LOAD_GRID, [50, 0])],
        aggregations: [agg(TEMP, "avg", [5, 7])],
      },
      "heatmap",
    )[0]!.data.values;
    expect(values).toEqual([
      [0, 0, 500, 500, 1000, 1000],
      [0, 50, 0, 50, 0, 50],
      [null, 5, null, null, 7, null],
    ]);
  });
});

describe("buildFrames — units", () => {
  const T_C = { ...columnFrom("T"), unit: "°C", description: "Oil temperature" };
  const VAR_T = { ...columnFrom("T", "var"), unit: "°C" };
  const RPM_U = { ...RPM, unit: "rpm", description: "Engine speed" };
  const LOAD_U = { ...LOAD, unit: "%" };

  test("a series carries its column's unit and description; a count only the description", () => {
    const configs = frames({
      dimensions: [],
      aggregations: [agg(T_C, "avg", [1]), agg(T_C, "count", [3])],
    }).map((f) => f.schema.fields[0]!.config);
    expect(configs).toEqual([
      { unit: "suffix:°C", description: "Oil temperature", displayNameFromDS: "avg(T)" },
      { description: "Oil temperature", displayNameFromDS: "count(T)" },
    ]);
  });

  test("a bracketed unit shows bare; an empty one not at all", () => {
    const configs = frames({
      dimensions: [],
      aggregations: [
        agg({ ...TEMP, unit: "[ dB ]" }, "var", [1]),
        agg({ ...RPM, unit: "[]" }, "avg", [2]),
      ],
    }).map((f) => f.schema.fields[0]!.config?.unit);
    expect(configs).toEqual(["suffix:dB^2", undefined]);
  });

  test("a Greek mu reads as a micro sign, also in a suffix", () => {
    const column = { ...TEMP, unit: "μs" };
    const units = frames({
      dimensions: [],
      aggregations: [agg(column, "avg", [1]), agg(column, "var", [1])],
    }).map((f) => f.schema.fields[0]!.config?.unit);
    expect(units).toEqual(["µs", "suffix:µs^2"]);
  });

  test("a pivoted series carries the unit without a display name", () => {
    const fields = frame({
      dimensions: [tag(["s1"])],
      aggregations: [agg(T_C, "avg", [1])],
    }).schema.fields;
    expect(fields[0]!.config).toEqual({ unit: "suffix:°C", description: "Oil temperature" });
  });

  test("heatmap: each axis carries its own column's unit, the value field the aggregation's", () => {
    const fields = frames(
      {
        dimensions: [field(RPM_U, RPM3, [0]), field(LOAD_U, LOAD_GRID, [50])],
        aggregations: [agg(T_C, "var", [5])],
      },
      "heatmap",
    )[0]!.schema.fields;
    expect(fields.map((f) => f.config?.unit)).toEqual(["suffix:rpm", "percent", "suffix:°C^2"]);
  });

  test("histogram: an axis over a pre-aggregated column shows the reduced unit", () => {
    const fields = frame(
      { dimensions: [field(VAR_T, RPM3, [0])], aggregations: [agg(VAR_T, "var", [1])] },
      "histogram",
    ).schema.fields;
    expect(fields.map((f) => f.config?.unit)).toEqual(Array(3).fill("suffix:°C^2"));
  });

  test("table: a field dimension carries its unit and description", () => {
    const fields = frame(
      { dimensions: [field(RPM_U, RPM_GRID, [0])], aggregations: [agg(TEMP, "avg", [1])] },
      "table",
    ).schema.fields;
    expect(fields[0]!.config).toEqual({ unit: "suffix:rpm", description: "Engine speed" });
  });
});
