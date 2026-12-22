import type { DataSourceInstanceSettings } from '@grafana/data';
import { type BackendSrv, setBackendSrv } from '@grafana/runtime';
import { of } from 'rxjs';
import { DataSource } from './datasource';
import type { Config, PanelQuery } from './types';

const datasource = new DataSource({ name: 'hub', uid: 'hub', jsonData: {} } as DataSourceInstanceSettings<Config>);

test('the client requests through the resource URL with the data source headers', async () => {
  const fetch = jest.fn().mockReturnValue(of({ data: {} }));
  setBackendSrv({ fetch } as unknown as BackendSrv);
  jest.spyOn(datasource, 'buildResourcesDatasourceUrl').mockImplementation((path) => `/resources/${path}`);

  await datasource.client.fetchTable('a/b', 'c d');

  expect(fetch).toHaveBeenCalledWith(
    expect.objectContaining({
      url: '/resources/databases/a%2Fb/tables/c%20d',
      headers: expect.objectContaining({ 'X-Datasource-Uid': 'hub' }),
    })
  );
});

describe('filterQuery', () => {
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
