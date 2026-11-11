import { expect, test } from '@grafana/plugin-e2e';
import type { PanelQuery } from '../../src/datasource/types';
import { DATASOURCE, RANGE, SEED } from '../constants';

test('unknown table', async ({ request }) => {
  const query: PanelQuery = {
    refId: 'A',
    datasource: DATASOURCE,
    spec: { version: 1, ...SEED, table: 'missing', aggregations: [{ column: 'A', fn: 'count' }] },
  };
  const res = await request.post('/api/ds/query', { data: { ...RANGE, queries: [{ ...query, intervalMs: 60_000 }] } });

  expect(res.status()).toBe(400);
  const { A } = (await res.json()).results;
  expect(A).toMatchObject({ status: 422, errorSource: 'downstream' });
  expect(A.error).toContain('missing');
});
