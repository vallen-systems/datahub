import type { DataQueryRequest, DataSourceInstanceSettings } from '@grafana/data';
import { lastValueFrom } from 'rxjs';
import { DataSource } from './datasource';
import type { Database, Table } from '../client';
import type { Config, VariableQuery } from './types';
import { VariableSupport } from './variable-support';
import { stubVariables } from './variables.stub';

const HITS = {
  name: 'hits',
  columns: [
    { name: 'CHAN', kind: 'tag' },
    { name: 'A', kind: 'field' },
  ],
} as Table;

const datasource = new DataSource({ name: 'hub', uid: 'hub', jsonData: {} } as DataSourceInstanceSettings<Config>);
const fetchDatabases = jest
  .spyOn(datasource.client, 'fetchDatabases')
  .mockResolvedValue([{ name: 'plant-1' }, { name: 'plant-2' }] as Database[]);
const fetchTables = jest.spyOn(datasource.client, 'fetchTables').mockResolvedValue([{ name: 'hits' }]);
const fetchTable = jest
  .spyOn(datasource.client, 'fetchTable')
  .mockImplementation(async (_db, name) =>
    name === HITS.name ? HITS : Promise.reject(new Error(`Unknown table: ${name}`))
  );
const fetchTagValues = jest.spyOn(datasource.client, 'fetchTagValues').mockResolvedValue(['1', '2']);
const variables = new VariableSupport(datasource);

async function run(query: Omit<VariableQuery, 'refId'>) {
  const request = { targets: [{ refId: 'A', ...query }], scopedVars: {} } as unknown as DataQueryRequest<VariableQuery>;
  const { data } = await lastValueFrom(variables.query(request));
  return data.map((v: { text: string }) => v.text);
}

beforeEach(() => {
  jest.clearAllMocks();
  stubVariables({ db: 'plant-1', dbs: ['plant-1', 'plant-2'] });
});

test.each([
  [{}, ['plant-1', 'plant-2']],
  [{ queryType: 'databases' }, ['plant-1', 'plant-2']],
  [{ queryType: 'tables', database: 'plant-1' }, ['hits']],
  [{ queryType: 'columns', database: 'plant-1', table: 'hits' }, ['CHAN', 'A']],
  [{ queryType: 'columns', database: 'plant-1', table: 'hits', columnKind: 'field' }, ['A']],
  [{ queryType: 'columns', database: 'plant-1', table: 'hits', columnKind: 'tag' }, ['CHAN']],
  [{ queryType: 'tagValues', database: 'plant-1', table: 'hits', column: 'CHAN' }, ['1', '2']],
] as Array<[Omit<VariableQuery, 'refId'>, string[]]>)('%j lists %j', async (query, values) => {
  expect(await run(query)).toEqual(values);
});

test('fails for an unknown table', async () => {
  await expect(run({ queryType: 'columns', database: 'plant-1', table: 'other' })).rejects.toThrow(
    'Unknown table: other'
  );
});

test('resolves a variable before fetching', async () => {
  expect(await run({ queryType: 'tagValues', database: '$db', table: 'hits', column: 'CHAN' })).toEqual(['1', '2']);
  expect(fetchTagValues).toHaveBeenCalledWith('plant-1', 'hits', 'CHAN');
});

test.each([
  { queryType: 'tables', database: '$dbs' },
  { queryType: 'tables', database: 'x_$dbs' },
  { queryType: 'tables', database: '$unknown' },
  { queryType: 'tables' },
  { queryType: 'columns', database: 'plant-1' },
  { queryType: 'tagValues', database: 'plant-1', table: 'hits' },
  { queryType: 'bogus' },
] as Array<Omit<VariableQuery, 'refId'>>)('lists nothing and fetches nothing for %j', async (query) => {
  expect(await run(query)).toEqual([]);
  expect(fetchTables).not.toHaveBeenCalled();
  expect(fetchTable).not.toHaveBeenCalled();
  expect(fetchTagValues).not.toHaveBeenCalled();
});

test('lists nothing for a string query', async () => {
  const request = { targets: ['SHOW DATABASES'], scopedVars: {} } as unknown as DataQueryRequest<VariableQuery>;
  expect((await lastValueFrom(variables.query(request))).data).toEqual([]);
  expect(fetchDatabases).not.toHaveBeenCalled();
});
