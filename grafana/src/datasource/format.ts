import type { Dimension, Format, QuerySpec } from './types';

function dimensionsOf(spec: QuerySpec): Dimension[] {
  return spec.dimensions ?? [];
}

function countOf(spec: QuerySpec, kind: Dimension['kind']): number {
  return dimensionsOf(spec).filter((d) => d.kind === kind).length;
}

/** Read from the time and field dimensions only: a tag dimension multiplies fields, never rows. */
export function inferFormat(spec: QuerySpec): Format {
  const fields = countOf(spec, 'field');
  if (countOf(spec, 'time') > 0 || fields === 0) {
    return 'timeseries';
  }
  if (fields === 1) {
    return 'histogram';
  }
  if (fields === 2 && spec.aggregations.length === 1 && countOf(spec, 'tag') === 0) {
    return 'heatmap';
  }
  return 'table';
}

/**
 * The formats the spec can render, inferred one first. A heatmap wants one aggregation and no tag
 * breakout: its cells are one value each, and either would put two fields on the same cell.
 */
export function formatsFor(spec: QuerySpec): Format[] {
  const time = countOf(spec, 'time') > 0;
  const fields = countOf(spec, 'field');
  const single = spec.aggregations.length === 1 && countOf(spec, 'tag') === 0;

  const formats: Format[] = [inferFormat(spec), 'table'];
  if (time || fields === 0) {
    formats.push('timeseries');
  }
  if (!time && fields === 1) {
    formats.push('histogram');
  }
  if (single && (fields === 2 || (time && fields === 1))) {
    formats.push('heatmap');
  }
  return [...new Set(formats)];
}

/**
 * Null when the shape can drive a Grafana-managed alert rule, else why it cannot. Alerting reduces
 * a time series into a condition, so a frame with no time axis offers it nothing.
 */
export function alertNotice(spec: QuerySpec): string | null {
  if (spec.aggregations.length > 1) {
    return 'Aggregations carry no label, so alerting cannot tell their series apart. Alert on one aggregation per query.';
  }
  if (countOf(spec, 'field') === 0) {
    return null;
  }
  if (countOf(spec, 'time') === 0) {
    return 'A histogram or heatmap carries no time axis. Alert on a Time dimension, filtered to the range of interest.';
  }
  return 'A field dimension breaks the series out by bucket, and a bucket that first appears is a new alert instance. Alert on the aggregations alone, or accept new instances.';
}
