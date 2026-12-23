import { expect, test } from '@grafana/plugin-e2e';
import { SEED } from '../constants';

test('builds a query from the loaded databases, tables, columns and tag values', async ({ panelEditPage, page }) => {
  await panelEditPage.datasource.set('Vallen DataHub');
  const editor = panelEditPage.getQueryEditorRow('A');
  const choose = async (combobox: ReturnType<typeof editor.getByRole>, option: string) => {
    await combobox.click();
    // Filter first: the dev stack may hold more databases than the list shows.
    await combobox.fill(option);
    // Match the label alone: an option's accessible name also holds its description.
    await page.getByRole('option').getByText(option, { exact: true }).click();
  };
  const pick = async (combobox: ReturnType<typeof editor.getByRole>, option: string) => {
    await choose(combobox, option);
    await expect(combobox).toHaveValue(option);
  };

  await pick(editor.getByRole('combobox', { name: 'Database' }), SEED.database);
  await pick(editor.getByRole('combobox', { name: 'Table' }), SEED.table);
  await editor.getByRole('button', { name: /Presets/ }).click();
  await page.getByRole('menuitem', { name: 'Timeseries', exact: true }).click();
  await choose(editor.getByRole('combobox', { name: 'CHAN' }), '2');

  // Timeseries is a time dimension and avg(A). A section's trailing picker adds a row and empties again.
  await choose(editor.getByPlaceholder('+ Dimension'), 'A');
  const width = editor.getByRole('spinbutton', { name: 'Dimension 2 bucket width' });
  await width.fill('10');
  await width.press('Enter');

  await pick(editor.getByRole('combobox', { name: 'Aggregation 1 function' }), 'max');
  await choose(editor.getByPlaceholder('+ Aggregation'), 'B');
  await expect(editor.getByPlaceholder('+ Aggregation')).toHaveValue('');

  const res = await panelEditPage.refreshPanel();
  expect(res.ok()).toBe(true);
  expect(res.request().postDataJSON().queries[0].spec).toEqual({
    version: 1,
    ...SEED,
    filters: { tags: { CHAN: '2' } },
    dimensions: [{ kind: 'time' }, { kind: 'field', column: 'A', buckets: { width: 10 } }],
    aggregations: [
      { column: 'A', fn: 'max' },
      { column: 'B', fn: 'avg' },
    ],
  });
});
