import type { DataSourceInstanceSettings } from '@grafana/data';
import { DataSource } from './datasource';
import type { Config, PanelQuery } from './types';

describe('filterQuery', () => {
  const datasource = new DataSource({ name: 'hub', uid: 'hub', jsonData: {} } as DataSourceInstanceSettings<Config>);

  const spec = { version: 1 as const, database: 'plant-1', table: 'engine', dimensions: [] };

  test('runs a query without a spec, or one bound to a table with an aggregation', () => {
    expect(datasource.filterQuery({ refId: 'A' } as PanelQuery)).toBe(true);
    expect(
      datasource.filterQuery({ refId: 'A', spec: { ...spec, aggregations: [{ column: 'TEMP', fn: 'avg' }] } })
    ).toBe(true);
  });

  test('holds a query until it is bound and aggregates', () => {
    expect(datasource.filterQuery({ refId: 'A', spec: { ...spec, table: undefined, aggregations: [] } })).toBe(false);
    expect(datasource.filterQuery({ refId: 'A', spec: { ...spec, aggregations: [] } })).toBe(false);
  });
});
