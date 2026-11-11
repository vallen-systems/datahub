import {
  AGGREGATE_FNS,
  type AggregateFn,
  type Aggregation,
  type Column,
  type Dimension,
  type Format,
  type QuerySpec,
} from './types';

const MAX_DIMENSIONS = 8;

/** Time has no column; this stands in for it in the dimension picker. */
export const TIME = '_time';

export function emptySpec(): QuerySpec {
  return { version: 1, dimensions: [], aggregations: [] };
}

/** Bound to a table, with at least one aggregation. The editor keeps unfinished rows out of the spec. */
export function isSpecRunnable(spec?: QuerySpec): boolean {
  return !!spec?.database && !!spec.table && spec.aggregations.length > 0;
}

/** Restrictions 2 and 3 as an affordance: what the shape still admits. */
export function canAdd(dimensions: Dimension[], kind: Dimension['kind']): boolean {
  if (dimensions.length >= MAX_DIMENSIONS) {
    return false;
  }
  const time = dimensions.some((d) => d.kind === 'time');
  const fields = dimensions.filter((d) => d.kind === 'field').length;
  if (kind === 'time') {
    return !time && fields <= 1;
  }
  if (kind === 'field') {
    return fields < (time ? 1 : 2);
  }
  return true;
}

/** Columns already spoken for: a column may take part in only one dimension. */
export function usedColumns(dimensions: Dimension[]): Set<string> {
  return new Set(dimensions.flatMap((dim) => (dim.kind === 'time' ? [] : [dim.column])));
}

/** What a dimension may group by: Time, and the columns not `taken` whose kind is `addable`. */
export function dimensionOptions(columns: Column[], taken: Set<string>, addable: (kind: Dimension['kind']) => boolean) {
  return [
    ...(addable('time') ? [{ label: 'Time', value: TIME }] : []),
    ...columns
      .filter((c) => addable(c.kind) && !taken.has(c.name))
      .map((c) => ({ label: c.name, value: c.name, description: c.kind })),
  ];
}

/** The column's kind is the dimension's. A width is in the column's unit, so it goes. */
export function dimensionOf(columns: Column[], value: string): Dimension {
  const kind = value === TIME ? 'time' : columns.find((c) => c.name === value)!.kind;
  return kind === 'time' ? { kind } : { kind, column: value };
}

/** All functions off a raw column, only its own off a pre-aggregated one, none off no column. */
export function functionsOf(column?: Column): readonly AggregateFn[] {
  if (!column) {
    return [];
  }
  return column.preAggregateFn ? [column.preAggregateFn] : AGGREGATE_FNS;
}

/** A `$variable`; the server rejects column names starting with `$`. */
export function isVariable(name: string): boolean {
  return name.startsWith('$');
}

export function fieldOptions(columns: Column[]) {
  return columns.filter((c) => c.kind === 'field').map((c) => ({ label: c.name, value: c.name }));
}

export function aggregationOf(columns: Column[], name: string, fn: AggregateFn = 'avg'): Aggregation {
  return { column: name, fn: columns.find((c) => c.name === name)?.preAggregateFn ?? fn };
}

/** Re-point a spec at another table of its database, keeping only what the new table can answer. */
export function withTable(spec: QuerySpec, table: string, to: Column[]): QuerySpec {
  const find = (name: string, kind: Column['kind']) => to.find((c) => c.name === name && c.kind === kind);
  const tags = Object.entries(spec.filters?.tags ?? {}).filter(([column]) => find(column, 'tag'));

  return {
    ...spec,
    table,
    filters: tags.length > 0 ? { tags: Object.fromEntries(tags) } : undefined,
    dimensions: (spec.dimensions ?? []).flatMap((dim): Dimension[] => {
      // Literal writes, so a key an older spec saved goes on the first edit.
      if (dim.kind === 'time') {
        return [{ kind: 'time' }];
      }
      if (!find(dim.column, dim.kind)) {
        return [];
      }
      return dim.kind === 'tag'
        ? [{ kind: 'tag', column: dim.column }]
        : [{ kind: 'field', column: dim.column, buckets: dim.buckets }];
    }),
    aggregations: spec.aggregations.filter(
      (agg) => isVariable(agg.column) || functionsOf(find(agg.column, 'field')).includes(agg.fn)
    ),
  };
}

export type Preset = {
  label: string;
  spec: QuerySpec;
  format?: Format;
};

/**
 * A preset is a spec literal: it replaces the query rather than configuring it. Only presets the
 * bound table can answer are listed.
 */
export function presetsFor(spec: QuerySpec, columns: Column[]): Preset[] {
  const [firstField, secondField] = columns.filter((c) => c.kind === 'field');
  const tag = columns.find((c) => c.kind === 'tag');
  if (!firstField) {
    return [];
  }

  // A distribution counts; a series averages. Either falls back to what the table does store.
  const first = firstField.name;
  const value = aggregationOf(columns, first);
  const counted = aggregationOf(columns, first, 'count');

  const stamp = (dimensions: Dimension[], agg: Aggregation): QuerySpec => ({
    ...spec,
    dimensions,
    aggregations: [agg],
  });

  const presets: Preset[] = [{ label: 'Timeseries', spec: stamp([{ kind: 'time' }], value) }];
  if (tag) {
    presets.push({
      label: 'Per-tag timeseries',
      spec: stamp([{ kind: 'time' }, { kind: 'tag', column: tag.name }], value),
    });
  }
  presets.push(
    { label: 'Statistic', spec: stamp([], value) },
    { label: 'Histogram', spec: stamp([{ kind: 'field', column: first }], counted) },
    {
      label: 'Heatmap over time',
      spec: stamp([{ kind: 'time' }, { kind: 'field', column: first }], counted),
      format: 'heatmap',
    }
  );
  if (secondField) {
    presets.push({
      label: 'Heatmap',
      spec: stamp(
        [
          { kind: 'field', column: first },
          { kind: 'field', column: secondField.name },
        ],
        counted
      ),
    });
  }
  return presets;
}
