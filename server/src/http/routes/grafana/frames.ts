import assert from "node:assert/strict";
import { aggregateUnit, type AggregateFn } from "#aggregation.ts";
import {
  edgeDecimals,
  gridEdge,
  type DimensionResult,
  type Query,
  type Grid,
  type QueryResult,
} from "#storage/index.ts";
import type { Column, EpochMicroseconds } from "#types.ts";
import type { Format } from "./query.schema.ts";

/**
 * Mirrors @grafana/data's FieldType:
 * https://github.com/grafana/grafana/blob/main/packages/grafana-data/src/types/dataFrame.ts
 */
export type FieldType =
  | "time"
  | "number"
  | "string"
  | "boolean"
  | "enum"
  | "geo"
  | "trace"
  | "frame"
  | "nestedFrames"
  | "other";

/**
 * Mirrors @grafana/data's QueryResultMeta:
 * https://github.com/grafana/grafana/blob/main/packages/grafana-data/src/types/data.ts
 *
 * `custom` carries the resolved grid per spec dimension, in spec order and `null` where a
 * dimension has none. The editor reads a field's resolved width back from it.
 */
export type FrameMeta = {
  type?: "timeseries-multi" | "numeric-multi" | "histogram" | "heatmap-cells";
  /** Non-zero promises the dataplane contract, which server-side expressions then read strictly. */
  typeVersion?: [number, number];
  /** Explore's view and the top panel suggestion. No value for histogram or heatmap. */
  preferredVisualisationType?: "table";
  /** Panel Explore renders the frame with, in place of graph and table; "Add to dashboard" picks it. */
  preferredVisualisationPluginId?: "histogram" | "heatmap";
  custom?: { grids: (Grid | null)[] };
  /** Query Inspector → Stats lists them. */
  stats?: { displayName: string; value: number; unit?: string }[];
};

/**
 * Subset of @grafana/data's FieldConfig:
 * https://github.com/grafana/grafana/blob/main/packages/grafana-data/src/types/dataFrame.ts
 */
export type FieldConfig = {
  displayName?: string;
  displayNameFromDS?: string;
  description?: string;
  unit?: string;
  decimals?: number;
  min?: number;
  max?: number;
};

export type FieldMeta = {
  config?: FieldConfig;
  labels?: Record<string, string>;
};

export type JsonField = {
  name: string;
  /** Go builds the field from `typeInfo` alone; `type` is what Grafana's own API serves. */
  type: FieldType;
  typeInfo: { frame: "time.Time" | "float64"; nullable: boolean };
  config?: FieldConfig;
  labels?: Record<string, string>;
};

/**
 * Grafana's JSON data frame, the wire `data.Frame.UnmarshalJSON` reads:
 * https://github.com/grafana/grafana-plugin-sdk-go/blob/v0.298.0/data/frame_json.go
 */
export type JsonFrame = {
  schema: { meta?: FrameMeta; fields: JsonField[] };
  /** A time field's values are epoch milliseconds; `nanos` carries their sub-millisecond remainder. */
  data: { values: (number | null)[][]; nanos?: (number[] | null)[] };
};

export class JsonFrameBuilder {
  private meta?: FrameMeta;
  private fields: JsonField[] = [];
  private values: (number | null)[][] = [];
  private nanos: (number[] | null)[] = [];

  setMeta(meta: FrameMeta): void {
    this.meta = meta;
  }

  addTime(name: string, values: EpochMicroseconds[]): void {
    const ms = values.map((v) => Math.floor(v / 1000));
    // Go adds this remainder back onto the millisecond. An all-zero array is omitted, as the SDK omits it.
    const ns = values.map((v, i) => (v - ms[i]! * 1000) * 1000);
    this.add(
      // The dataplane reader refuses a nullable time field, and no time value is ever null.
      { name, type: "time", typeInfo: { frame: "time.Time", nullable: false } },
      ms,
      undefined,
      ns.some((v) => v !== 0) ? ns : null,
    );
  }

  addNumber(name: string, values: (number | null)[], meta?: FieldMeta): void {
    this.add(
      { name, type: "number", typeInfo: { frame: "float64", nullable: true } },
      values,
      meta,
    );
  }

  toJSON(): JsonFrame {
    const schema = this.meta ? { meta: this.meta, fields: this.fields } : { fields: this.fields };
    // Key order is load-bearing for Go's streaming reader: `schema` before `data`, or the fields are
    // still nil when the values arrive; `values` before `nanos`, or it panics on more than one row.
    return this.nanos.some((n) => n !== null)
      ? { schema, data: { values: this.values, nanos: this.nanos } }
      : { schema, data: { values: this.values } };
  }

  private add(
    field: JsonField,
    values: (number | null)[],
    meta?: FieldMeta,
    nanos: number[] | null = null,
  ): void {
    const expected = this.values[0]?.length;
    assert(
      expected === undefined || values.length === expected,
      `Field "${field.name}" length ${values.length} ≠ frame length ${expected}`,
    );
    const jsonField: JsonField = { ...field };
    if (meta?.config && Object.keys(meta.config).length > 0) jsonField.config = meta.config;
    if (meta?.labels) jsonField.labels = meta.labels;
    this.fields.push(jsonField);
    this.values.push(values);
    this.nanos.push(nanos);
  }
}

/** VisualAE brackets its units (`[dB]`); the axis shows them bare. `[]` is no unit. */
function bareUnit(unit?: string): string | undefined {
  return unit?.replace(/^\[(.*)\]$/, "$1").trim() || undefined;
}

/** Grafana unit ids for frequent units; time, Hz and V rescale (1500 µs shows as 1.5 ms). */
const GRAFANA_UNITS: Record<string, string> = {
  ns: "ns",
  µs: "µs",
  ms: "ms",
  s: "s",
  Hz: "si:Hz",
  kHz: "si:kHz",
  V: "si:V",
  mV: "si:mV",
  µV: "si:µV",
  dB: "dB",
  "%": "percent",
};

/** Any other unit is a `suffix:`, which never rescales. */
function grafanaUnit(unit: string): string {
  const micro = unit.replaceAll("μ", "µ"); // Greek mu to micro sign
  return GRAFANA_UNITS[micro] ?? `suffix:${micro}`;
}

/**
 * A column's unit and description, empty ones omitted: Grafana fills panel defaults only where
 * config is null. `fn` is the aggregation's, none on a bucket axis.
 */
function fieldConfig(column: Column, fn?: AggregateFn): FieldConfig {
  const config: FieldConfig = {};
  // A pre-aggregated column answers only its own fn.
  const unit = aggregateUnit(column.preAggregateFn ?? fn, bareUnit(column.unit));
  if (unit) config.unit = grafanaUnit(unit);
  if (column.description) config.description = column.description;
  return config;
}

/** A bucket axis's config; none on time, where Grafana ignores a unit. */
function axisMeta(dim: DimensionResult): FieldMeta | undefined {
  return dim.kind === "time" ? undefined : { config: fieldConfig(dim.column) };
}

/** One group's coordinates on a set of dimensions: bucket edges and tag values. */
type Tuple = (number | string)[];

const key = (tuple: Tuple) => JSON.stringify(tuple);

function compareTuples(a: Tuple, b: Tuple): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  }
  return 0;
}

/** A grid's `count` bucket edges, offset by `from`: 0 for lower edges, 1 for upper. */
function edges(grid: Grid | null, from = 0): number[] {
  return grid ? Array.from({ length: grid.count }, (_, i) => gridEdge(grid, i + from)) : [];
}

function tupleAt(result: QueryResult, of: number[], g: number): Tuple {
  return of.map((i) => result.dimensions[i]!.values[g]!);
}

/**
 * The tuples the result holds on `of`, ascending, not first-seen: a legend ordered by whichever
 * group holds the earliest row would move between evaluations. None is the one empty tuple.
 */
function distinct(result: QueryResult, of: number[]): Tuple[] {
  if (of.length === 0) return [[]];
  const tuples = result.dimensions[of[0]!]!.values.map((_, g) => tupleAt(result, of, g));
  return [...new Map(tuples.map((tuple) => [key(tuple), tuple])).values()].sort(compareTuples);
}

/** One value field, sparse: `values[i]` sits on row `rows[i]`, the rows where it has a group. */
type Series = { name: string; meta: FieldMeta; rows: number[]; values: (number | null)[] };

/**
 * One series per pivot tuple and aggregation, its values placed on `rows`.
 * Every dimension off the `axis` pivots into the series, told apart by labels alone.
 * Aggregations carry no label: two in an alert rule give duplicate label sets.
 */
function seriesOf(result: QueryResult, query: Query, axis: number[], rows: Tuple[]): Series[] {
  const dims = result.dimensions;
  const pivot = dims.flatMap((_, i) => (axis.includes(i) ? [] : [i]));
  const rowOf = new Map(rows.map((tuple, i) => [key(tuple), i]));
  const pivots = distinct(result, pivot);
  const pivotOf = new Map(pivots.map((tuple, i) => [key(tuple), i]));

  // Per pivot, the group at each row. Both maps hold every group's tuple: built from these groups,
  // or from the grid they were decoded on. Neither lookup can miss.
  const groupAt = pivots.map(() =>
    Array.from({ length: rows.length }, () => undefined as number | undefined),
  );
  const length = result.aggregations[0]?.values.length ?? 0;
  for (let g = 0; g < length; g++) {
    const p = pivotOf.get(key(tupleAt(result, pivot, g)))!;
    const r = rowOf.get(key(tupleAt(result, axis, g)));
    assert(r !== undefined, `Group ${g} has no row`);
    groupAt[p]![r] = g;
  }

  // A filter entry pins one value across the frame, so it names the instance; a list does not.
  const filterLabels = Object.entries(query.filters.tags).flatMap(([column, value]) =>
    typeof value === "string" ? [[column, value] as const] : [],
  );

  return pivots.flatMap((tuple, p) => {
    const at = groupAt[p]!.flatMap((g, r) => (g === undefined ? [] : [[r, g] as const]));
    const labels: Record<string, string> = Object.fromEntries(filterLabels);
    pivot.forEach((dimension, j) => {
      const dim = dims[dimension]!;
      if (dim.kind === "tag") {
        labels[dim.column.name] = tuple[j] as string;
      } else if (dim.kind === "field") {
        // Printed off the same scaled-integer grid as the values, so a label never drifts.
        // A pivoted bucket with a row has a grid.
        labels[dim.column.name] = (tuple[j] as number).toFixed(edgeDecimals(dim.grid!));
      }
    });
    return result.aggregations.map((agg) => {
      const name = `${agg.fn}(${agg.column.name})`;
      const config = fieldConfig(agg.column, agg.fn);
      // It short-circuits Grafana's label composition, fatal once a field's identity varies.
      if (pivot.length === 0) config.displayNameFromDS = name;
      return {
        name,
        meta: { config, labels: Object.keys(labels).length > 0 ? labels : undefined },
        rows: at.map(([r]) => r),
        values: at.map(([, g]) => agg.values[g]!),
      };
    });
  });
}

/** Every series over `length` rows, `null` where a row holds no group of it. */
function addWide(b: JsonFrameBuilder, series: Series[], length: number): void {
  for (const s of series) {
    const values = Array.from({ length }, () => null as number | null);
    s.rows.forEach((r, i) => (values[r] = s.values[i]!));
    b.addNumber(s.name, values, s.meta);
  }
}

/** One field and any tags: one row per bucket of the field's grid. A null grid has no rows. */
function histogram(result: QueryResult, query: Query, grids: (Grid | null)[]): JsonFrameBuilder {
  const axis = result.dimensions.findIndex((dim) => dim.kind === "field");
  const xMin = edges(grids[axis]!);
  const b = new JsonFrameBuilder();
  b.setMeta({ type: "histogram", preferredVisualisationPluginId: "histogram", custom: { grids } });
  const meta = axisMeta(result.dimensions[axis]!);
  b.addNumber("xMin", xMin, meta);
  b.addNumber("xMax", edges(grids[axis]!, 1), meta);
  const rows = xMin.map((e) => [e]);
  addWide(b, seriesOf(result, query, [axis], rows), rows.length);
  return b;
}

/**
 * `[time, field]` or `[field, field]`, one aggregation, no tag: one row per (x, y) cell, x-major,
 * `null` where no group. A null grid has no cells.
 *
 * Dense (no `yMax`), as Grafana mishandles sparse frames:
 * - https://github.com/grafana/grafana/issues/126212: forces a log y scale
 * - https://github.com/grafana/grafana/issues/126213: numeric x renders nothing
 */
function heatmap(result: QueryResult, grids: (Grid | null)[]): JsonFrameBuilder {
  // Time is x wherever the spec put it; two fields keep spec order.
  const [i, j] = result.dimensions[1]!.kind === "time" ? [1, 0] : [0, 1];
  const [x, y] = [result.dimensions[i]!, result.dimensions[j]!];
  const [xGrid, yGrid] = [grids[i]!, grids[j]!];
  const agg = result.aggregations[0]!;
  const xs = edges(xGrid);
  const ys = edges(yGrid);

  const values: (number | null)[] = Array.from({ length: xs.length * ys.length }, () => null);
  // A group exists only on a grid, so neither is null here.
  const index = (grid: Grid | null, v: number) => Math.round((v - grid!.start) / grid!.width);
  agg.values.forEach((value, g) => {
    const xi = index(xGrid, x.values[g] as number);
    const yi = index(yGrid, y.values[g] as number);
    values[xi * ys.length + yi] = value;
  });

  const xMin = xs.flatMap((e) => ys.map(() => e));
  const b = new JsonFrameBuilder();
  // Without it, Explore draws a time-x heatmap's yMin and values as lines.
  b.setMeta({
    type: "heatmap-cells",
    preferredVisualisationPluginId: "heatmap",
    custom: { grids },
  });
  if (x.kind === "time") {
    b.addTime("xMin", xMin as EpochMicroseconds[]);
  } else {
    b.addNumber("xMin", xMin, axisMeta(x));
  }
  b.addNumber(
    "yMin",
    xs.flatMap(() => ys),
    axisMeta(y),
  );
  b.addNumber(`${agg.fn}(${agg.column.name})`, values, { config: fieldConfig(agg.column, agg.fn) });
  return b;
}

/**
 * The Grafana JSON frames of one result, `meta.custom.grids` on the first; the editor reads no
 * other. Rows are the time dimension, else the field dimensions, sparse: only the tuples the result
 * holds. A histogram's rows are its whole grid and a heatmap is one cell per row, so an empty bucket
 * keeps its place.
 *
 * A timeseries is typed by the dataplane contract: one `timeseries-multi` or `numeric-multi` frame
 * per series, holding only its own rows: in a wide frame a missed bucket is a null, which alerting
 * reads as NaN.
 * No series is one typed frame with no fields.
 * Time has no `config.interval`, or Grafana breaks the line at every empty bucket.
 */
export function buildFrames(result: QueryResult, query: Query, format: Format): JsonFrame[] {
  const dims = result.dimensions;
  const grids = dims.map((dim) => (dim.kind === "tag" ? null : dim.grid));
  if (format === "heatmap") {
    // Trailing empty frame stops Grafana's suggestions from crashing on heatmap-only data.
    // Drop once https://github.com/grafana/grafana/issues/126200 is fixed.
    // It carries the plugin id too, or Explore shows it as an empty table.
    const empty = new JsonFrameBuilder();
    empty.setMeta({ preferredVisualisationPluginId: "heatmap" });
    return [heatmap(result, grids).toJSON(), empty.toJSON()];
  }
  if (format === "histogram") {
    return [histogram(result, query, grids).toJSON()];
  }

  const time = dims.findIndex((dim) => dim.kind === "time");
  const axis = time >= 0 ? [time] : dims.flatMap((dim, i) => (dim.kind === "field" ? [i] : []));
  const rows = distinct(result, axis);
  const series = seriesOf(result, query, axis, rows);

  if (format === "table") {
    const b = new JsonFrameBuilder();
    b.setMeta({ preferredVisualisationType: "table", custom: { grids } });
    axis.forEach((dimension, j) => {
      const dim = dims[dimension]!;
      const values = rows.map((tuple) => tuple[j] as number);
      if (dim.kind === "time") {
        b.addTime("time", values as EpochMicroseconds[]);
      } else {
        b.addNumber(dim.column.name, values, axisMeta(dim));
      }
    });
    addWide(b, series, rows.length);
    return [b.toJSON()];
  }

  const typed: FrameMeta = {
    type: time >= 0 ? "timeseries-multi" : "numeric-multi",
    typeVersion: [0, 1],
  };
  const first: FrameMeta = { ...typed, custom: { grids } };
  // Only a result with no groups has a series with no rows: `[]` pivots on the empty tuple regardless.
  const held = series.filter((s) => s.rows.length > 0);
  if (held.length === 0) {
    const b = new JsonFrameBuilder();
    b.setMeta(first);
    return [b.toJSON()];
  }
  return held.map((s, i) => {
    const b = new JsonFrameBuilder();
    b.setMeta(i === 0 ? first : typed);
    if (time >= 0) {
      b.addTime(
        "time",
        s.rows.map((r) => rows[r]![0] as EpochMicroseconds),
      );
    }
    b.addNumber(s.name, s.values, s.meta);
    return b.toJSON();
  });
}
