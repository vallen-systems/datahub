import { expect, test as setup } from '@grafana/plugin-e2e';
import type { PanelQuery, VariableQuery } from '../src/datasource/types';
import { DATASOURCE, SEED, SEED_OTHER } from './constants';

// The server's `ABS_DATE_TIME_ID`, restated: the server is ESM, the plugin CommonJS.
const ABS_DATE_TIME = 'AbsDateTime';

setup('provisioned data source is healthy, then seed', async ({ request, playwright }) => {
  // Fail fast instead of timing out on the data source health below.
  expect(process.env.DATAHUB_TOKEN, 'DATAHUB_TOKEN unset: add it to .env.e2e').toBeTruthy();
  const serverUrl = `http://127.0.0.1:${process.env.DATAHUB_PORT}`;
  const server = await request.get(`${serverUrl}/health`).catch(() => null);
  expect(server?.ok(), `no server on ${serverUrl}: run \`pnpm run e2e:up\``).toBe(true);
  const datasource = await request.get(`/api/datasources/uid/${DATASOURCE.uid}`);
  expect(datasource.ok(), `no data source uid ${DATASOURCE.uid}: run \`pnpm run e2e:up\``).toBe(true);

  await expect
    .poll(
      async () => {
        const res = await request.get(`/api/datasources/uid/${DATASOURCE.uid}/health`);
        if (res.status() === 404) {
          return { status: 404 };
        }
        const { status, message } = await res.json();
        return { status, message };
      },
      { timeout: 60_000 }
    )
    .toEqual({ status: 'OK', message: 'Connected' });
  const { version, commit } = await (await request.get('/api/health')).json();
  console.log(`Grafana ${version} (${commit})`);

  const datahub = await playwright.request.newContext({
    baseURL: serverUrl,
    extraHTTPHeaders: { Authorization: `Bearer ${process.env.DATAHUB_TOKEN}` },
  });
  const seed = async ({ database, table }: { database: string; table: string }, rows: unknown[][]) => {
    // The stack outlives a run: start from nothing. The database delete takes tables and rows, not tokens.
    const tokenName = `${database}-uploader`;
    expect([204, 404]).toContain((await datahub.delete(`/v1/tokens/${tokenName}`)).status());
    expect([204, 404]).toContain((await datahub.delete(`/v1/databases/${database}`)).status());
    expect((await datahub.post('/v1/databases', { data: { name: database } })).status()).toBe(201);
    const token = await datahub.post('/v1/tokens', {
      data: { name: tokenName, databases: [database], permissions: ['database:write'] },
    });
    expect(token.status()).toBe(201);
    const { secret } = await token.json();

    const uploader = await playwright.request.newContext({
      baseURL: serverUrl,
      extraHTTPHeaders: { Authorization: `Bearer ${secret}` },
    });
    const setupRes = await uploader.post('/upload/vjson/v1/setup', {
      data: {
        attributes: {
          [ABS_DATE_TIME]: { type: 'dateTime' },
          CHAN: { type: 'uint32' },
          A: { type: 'float32', unit: 'dB' },
          B: { type: 'float32' },
        },
        // On a HIT channel, CHAN is a tag.
        virtual_channels: { [table]: { prop: ['HIT'], attributes: [ABS_DATE_TIME, 'CHAN', 'A', 'B', 'var(A)'] } },
      },
    });
    expect(setupRes.status()).toBe(201);
    const data = await uploader.post('/upload/vjson/v1/data', { data: { data: rows.map((row) => [table, ...row]) } });
    expect(await data.json()).toEqual({ [table]: { success: rows.length } });
    await uploader.dispose();
  };
  await seed(SEED, [
    ['2020-01-01T12:00:00Z', 1, 10, 1, 4],
    ['2020-01-01T12:00:01Z', 1, 20, 1, 5],
    ['2020-01-01T12:00:02Z', 2, 30, 2, 6],
  ]);
  await seed(SEED_OTHER, [['2020-01-01T12:00:00Z', 3, 10, 1, 4]]);
  await datahub.dispose();

  const target: PanelQuery = {
    refId: 'A',
    datasource: DATASOURCE,
    spec: {
      version: 1,
      ...SEED,
      dimensions: [{ kind: 'field', column: 'A', buckets: { width: 10 } }],
      aggregations: [{ column: 'A', fn: 'count' }],
    },
  };
  const custom = (name: string, value: string | string[]) => ({
    type: 'custom',
    name,
    query: [value].flat().join(','),
    multi: Array.isArray(value),
    current: { text: value, value },
  });
  const templated: PanelQuery = {
    ...target,
    spec: {
      ...target.spec,
      table: '$table',
      filters: { tags: { CHAN: '$chan' } },
      dimensions: [{ kind: 'field', column: '$column', buckets: { width: 10 } }],
      aggregations: [{ column: '$fields', fn: 'count' }],
    },
  };
  const dashboard = await request.post('/api/dashboards/db', {
    data: {
      overwrite: true,
      dashboard: {
        uid: 'e2e-panel',
        title: 'e2e panel',
        time: { from: '2020-01-01T12:00:00.000Z', to: '2020-01-01T12:00:03.000Z' },
        timezone: 'utc',
        templating: {
          list: [
            custom('table', SEED.table),
            custom('column', 'A'),
            custom('fields', ['A', 'B']),
            custom('chan', ['1', '2']),
          ],
        },
        panels: [
          { id: 1, type: 'histogram', title: 'histogram', gridPos: { x: 0, y: 0, w: 12, h: 8 }, targets: [target] },
          { id: 2, type: 'histogram', title: 'templated', gridPos: { x: 12, y: 0, w: 12, h: 8 }, targets: [templated] },
        ],
      },
    },
  });
  expect(dashboard.status()).toBe(200);

  const queryVariable = (name: string, query: Omit<VariableQuery, 'refId'>, value: string) => ({
    type: 'query',
    name,
    datasource: DATASOURCE,
    query: { refId: 'A', ...query },
    current: { text: value, value },
  });
  const variables = await request.post('/api/dashboards/db', {
    data: {
      overwrite: true,
      dashboard: {
        uid: 'e2e-variables',
        title: 'e2e variables',
        templating: {
          list: [
            queryVariable('database', { queryType: 'databases' }, SEED.database),
            queryVariable('table', { queryType: 'tables', database: '$database' }, SEED.table),
          ],
        },
      },
    },
  });
  expect(variables.status()).toBe(200);
});
