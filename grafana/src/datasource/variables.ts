import type { ScopedVars } from '@grafana/data';
import { getTemplateSrv } from '@grafana/runtime';
import type { Column, PanelQuery, TagFilter } from './types';

/** Dashboard variables as picker options; `single` keeps only those that resolve to one value. */
export function variableOptions({ single = false } = {}) {
  return getTemplateSrv()
    .getVariables()
    .filter((v) => v.type !== 'adhoc' && v.type !== 'groupby')
    .filter((v) => !single || !('multi' in v && (v.multi || v.includeAll)))
    .map((v) => ({ label: `$${v.name}`, value: `$${v.name}`, group: 'Variables' }));
}

/** `columns`, plus each single-value variable that names one of them, as that column under `$name`. */
export function withColumnVariables(columns: Column[], scopedVars?: ScopedVars): Column[] {
  return [
    ...columns,
    ...variableOptions({ single: true }).flatMap(({ value }) => {
      const column = columns.find((c) => c.name === getTemplateSrv().replace(value, scopedVars));
      return column ? [{ ...column, name: value }] : [];
    }),
  ];
}

/**
 * The values `value` interpolates to: a lone variable's values, else the text. A custom All value passes as text.
 * None for a multi-value variable inside literal text.
 */
function expand(value: string, scopedVars?: ScopedVars): string[] | undefined {
  const values: string[][] = [];
  const rest = getTemplateSrv().replace(value, scopedVars, (v: string | string[]) => {
    values.push([v].flat());
    return '';
  });
  if (values.length === 1 && rest === '') {
    return values[0]!;
  }
  return values.some((v) => v.length > 1) ? undefined : [getTemplateSrv().replace(value, scopedVars)];
}

/** The one name `value` stands for; none while it is unresolved or multi-value, as the server rejects `$`. */
export function resolveName(value: string | undefined, scopedVars?: ScopedVars): string | undefined {
  const values = (value && expand(value, scopedVars)) || [];
  return values.length === 1 && values[0] !== '' && !values[0]!.includes('$') ? values[0] : undefined;
}

export function interpolateSpec(query: PanelQuery, scopedVars?: ScopedVars): PanelQuery {
  const { spec } = query;
  if (!spec) {
    return query;
  }
  const one = (value: string) => getTemplateSrv().replace(value, scopedVars);
  const many = (value: string) => {
    const values = expand(value, scopedVars);
    if (!values) {
      throw new Error(`"${value}": a multi-value variable must stand alone`);
    }
    return values;
  };
  const tags: TagFilter = {};
  for (const [column, value] of Object.entries(spec.filters?.tags ?? {})) {
    const values = [value]
      .flat()
      .flatMap(many)
      .filter((v) => v !== '');
    if (values.length > 0) {
      // The server labels a series only by a single-value filter.
      tags[column] = values.length === 1 ? values[0]! : values;
    }
  }
  return {
    ...query,
    spec: {
      ...spec,
      database: spec.database && one(spec.database),
      table: spec.table && one(spec.table),
      filters: spec.filters && (Object.keys(tags).length > 0 ? { tags } : undefined),
      dimensions: spec.dimensions?.map((dim) => (dim.kind === 'time' ? dim : { ...dim, column: one(dim.column) })),
      // A multi-value variable applies the function to each of its columns.
      aggregations: spec.aggregations.flatMap((agg) => many(agg.column).map((column) => ({ ...agg, column }))),
    },
  };
}
