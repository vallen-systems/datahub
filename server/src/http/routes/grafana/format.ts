import type { Dimension, Format, QuerySpec } from "./query.schema.ts";

// The plugin's editor keeps a copy of `inferFormat` and `formatsFor` for its Auto label; the
// table-driven tests on both sides pin them to the same matrix.

function countOf(spec: QuerySpec, kind: Dimension["kind"]): number {
  return (spec.dimensions ?? []).filter((d) => d.kind === kind).length;
}

/** Read from the time and field dimensions only: a tag dimension multiplies fields, never rows. */
function inferFormat(spec: QuerySpec): Format {
  const fields = countOf(spec, "field");
  if (countOf(spec, "time") > 0 || fields === 0) return "timeseries";
  if (fields === 1) return "histogram";
  if (fields === 2 && spec.aggregations.length === 1 && countOf(spec, "tag") === 0) {
    return "heatmap";
  }
  return "table";
}

/**
 * The formats the spec can render, inferred one first. A heatmap wants one aggregation and no tag
 * breakout: its cells are one value each, and either would put two fields on the same cell.
 */
function formatsFor(spec: QuerySpec): Format[] {
  const time = countOf(spec, "time") > 0;
  const fields = countOf(spec, "field");
  const single = spec.aggregations.length === 1 && countOf(spec, "tag") === 0;

  const formats: Format[] = [inferFormat(spec), "table"];
  if (time || fields === 0) formats.push("timeseries");
  if (!time && fields === 1) formats.push("histogram");
  if (single && (fields === 2 || (time && fields === 1))) formats.push("heatmap");
  return [...new Set(formats)];
}

/** The pinned format where the spec can still render it, else the inferred one. */
export function effectiveFormat(spec: QuerySpec, pinned?: Format): Format {
  return pinned && formatsFor(spec).includes(pinned) ? pinned : inferFormat(spec);
}
