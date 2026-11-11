import { expect, test } from '@grafana/plugin-e2e';
import { SEED } from '../constants';

// The frame is formats.test.ts's job; this checks the saved panel model loads and renders.
test('saved panel renders', async ({ gotoPanelEditPage }) => {
  const panelEditPage = await gotoPanelEditPage({ dashboard: { uid: 'e2e-panel' }, id: '1' });

  await expect(panelEditPage.refreshPanel()).toBeOK();
  await expect(panelEditPage.panel.getErrorIcon()).toBeHidden();
});

test('panel query resolves dashboard variables', async ({ gotoPanelEditPage, page }) => {
  const panelEditPage = await gotoPanelEditPage({ dashboard: { uid: 'e2e-panel' }, id: '2' });

  const response = panelEditPage.refreshPanel();
  await expect(response).toBeOK();
  expect((await response).request().postDataJSON().queries[0].spec).toMatchObject({
    table: SEED.table,
    filters: { tags: { CHAN: ['1', '2'] } },
    dimensions: [{ column: 'A' }],
    aggregations: [{ column: 'A' }, { column: 'B' }],
  });

  await panelEditPage.getQueryEditorRow('A').getByRole('combobox', { name: 'Table' }).click();
  await expect(page.getByRole('option').getByText('$table', { exact: true })).toBeVisible();
  await expect(page.getByRole('option').getByText('$chan', { exact: true })).toHaveCount(0);
});
