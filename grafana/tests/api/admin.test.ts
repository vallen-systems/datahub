import type { APIResponse } from '@playwright/test';
import { expect, test } from '@grafana/plugin-e2e';
import { DATASOURCE, SEED } from '../constants';

const resources = `/api/datasources/uid/${DATASOURCE.uid}/resources`;

async function expectProblem(res: APIResponse, status: number) {
  expect(res.status()).toBe(status);
  expect(res.headers()['content-type']).toBe('application/problem+json');
}

test('the proxy opens read paths to Viewers and everything else to org Admins only', async ({
  request,
  playwright,
  baseURL,
}) => {
  const login = `viewer-${Date.now()}`;
  const password = 'viewer-password';
  const created = await request.post('/api/admin/users', { data: { login, password } });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  const viewer = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: { Authorization: `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}` },
  });

  try {
    const table = `${resources}/databases/${SEED.database}/tables/${SEED.table}`;
    expect((await viewer.get(`${resources}/databases/${SEED.database}/tables`)).status()).toBe(200);
    expect((await viewer.get(table)).status()).toBe(200);
    await expectProblem(await viewer.delete(table), 403);
    await expectProblem(await viewer.get(`${resources}/tokens`), 403);
    await expectProblem(await viewer.post(`${resources}/tokens`), 403);
    expect((await request.get(`${resources}/tokens`)).status()).toBe(200);
    // Grafana decodes this to `tokens/..`. Catches a router change the unit test can't see.
    await expectProblem(await request.get(`${resources}/tokens%2F%2e%2e`), 400);
  } finally {
    await viewer.dispose();
    await request.delete(`/api/admin/users/${id}`);
  }
});
