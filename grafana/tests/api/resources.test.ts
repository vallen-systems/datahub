import { expect, test } from '@grafana/plugin-e2e';
import { DATASOURCE, SEED } from '../constants';

test('tables via proxy', async ({ request }) => {
  const res = await request.get(`/api/datasources/uid/${DATASOURCE.uid}/resources/databases/${SEED.database}/tables`);

  expect(res.status()).toBe(200);
  expect((await res.json()).items).toContainEqual(expect.objectContaining({ name: SEED.table }));
});
