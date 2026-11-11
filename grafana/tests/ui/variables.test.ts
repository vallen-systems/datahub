import { expect, test } from '@grafana/plugin-e2e';
import { SEED, SEED_OTHER } from '../constants';

test('variable edit page previews the seeded names', async ({ gotoVariableEditPage }) => {
  const databases = await gotoVariableEditPage({ dashboard: { uid: 'e2e-variables' }, id: '0' });
  await databases.runQuery();
  await expect(databases).toDisplayPreviews([SEED.database, SEED_OTHER.database]);

  const tables = await gotoVariableEditPage({ dashboard: { uid: 'e2e-variables' }, id: '1' });
  await tables.runQuery();
  await expect(tables).toDisplayPreviews([SEED.table]);
});

test('picking a database lists its tables', async ({ gotoDashboardPage, page }) => {
  await gotoDashboardPage({ uid: 'e2e-variables' });
  await page.getByRole('combobox', { name: 'database' }).click();
  await page.getByRole('option', { name: SEED_OTHER.database, exact: true }).click();

  await page.getByRole('combobox', { name: 'table' }).click();
  await expect(page.getByRole('option', { name: SEED_OTHER.table, exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: SEED.table, exact: true })).toHaveCount(0);
});
