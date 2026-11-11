import { expect, test } from '@grafana/plugin-e2e';
import { SEED } from '../constants';

test('new uploader: database, token, secret, then delete both', async ({ page, context, playwright }) => {
  const database = `ui-${Date.now()}`;
  const tokenName = `${database}-uploader`;

  await page.goto('/a/vallen-datahub-app/databases');
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByRole('textbox', { name: /^Name\b/ }).fill(database);
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText(`Database ${database} created`)).toBeVisible();

  await page.locator('tr', { hasText: database }).getByRole('link', { name: 'Token', exact: true }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByText(database, { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: /^Name\b/ }).fill(tokenName);
  await page.getByRole('button', { name: 'Create' }).click();

  const secret = await page.getByRole('textbox', { name: 'Secret' }).inputValue();
  const asToken = await playwright.request.newContext({
    baseURL: `http://127.0.0.1:${process.env.DATAHUB_PORT}`,
    extraHTTPHeaders: { Authorization: `Bearer ${secret}` },
  });
  const current = await (await asToken.get('/v1/tokens/self')).json();
  const write = await asToken.post(`/influx/api/v2/write?bucket=${database}&precision=s`, {
    data: 't v=1 1700000000',
  });
  expect(write.status()).toBe(204);
  await asToken.dispose();
  expect(current).toMatchObject({ name: tokenName, databases: [database], permissions: ['database:write'] });

  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy to clipboard and close' }).click();
  await expect(page).toHaveURL(/\/tokens$/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(secret);

  const tokenRow = page.locator('tr', { hasText: tokenName });
  await expect(tokenRow).toContainText(database);

  // A failed delete keeps the modal open with the error; retrying succeeds.
  const tokenUrl = `**/resources/tokens/${tokenName}`;
  await page.route(tokenUrl, (route) => route.fulfill({ status: 500, json: { detail: 'server down' } }));
  await tokenRow.getByRole('button', { name: `Delete ${tokenName}` }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(dialog).toContainText('server down');
  await expect(tokenRow).toBeVisible();
  await page.unroute(tokenUrl);
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText(`Token ${tokenName} deleted`)).toBeVisible();
  await expect(tokenRow).toHaveCount(0);

  await page.goto(`/a/vallen-datahub-app/databases/${database}`);
  await page.getByRole('button', { name: 'Delete t', exact: true }).click();
  await dialog.getByRole('textbox').fill('t');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Table t deleted')).toBeVisible();
  await expect(page.getByText('No tables yet')).toBeVisible();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Delete' })).toBeDisabled();
  await dialog.getByRole('textbox').fill(database);
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText(`Database ${database} deleted`)).toBeVisible();
  await expect(page).toHaveURL(/\/databases$/);
});

test('an admin token is minted on all databases with admin alone', async ({ page, playwright }) => {
  const tokenName = `ui-admin-${Date.now()}`;
  await page.goto('/a/vallen-datahub-app/tokens');
  await page.getByRole('button', { name: 'New token' }).click();
  await page.getByRole('textbox', { name: /^Name\b/ }).fill(tokenName);
  await page.getByRole('dialog').getByText('admin', { exact: true }).click();
  await expect(page.locator('#token-databases')).toHaveCount(0);
  await page.getByRole('button', { name: 'Create' }).click();

  const secret = await page.getByRole('textbox', { name: 'Secret' }).inputValue();
  const asToken = await playwright.request.newContext({
    baseURL: `http://127.0.0.1:${process.env.DATAHUB_PORT}`,
    extraHTTPHeaders: { Authorization: `Bearer ${secret}` },
  });
  expect(await (await asToken.get('/v1/tokens/self')).json()).toMatchObject({
    name: tokenName,
    databases: '*',
    permissions: ['admin'],
  });
  expect((await asToken.delete(`/v1/tokens/${tokenName}`)).status()).toBe(204);
  await asToken.dispose();
});

test('a database lists its tables with their columns', async ({ page }) => {
  await page.goto('/a/vallen-datahub-app/databases');
  await page.getByPlaceholder('Filter databases').fill(SEED.database);
  await page.getByRole('link', { name: SEED.database, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(SEED.database);

  await page.locator('tr', { hasText: SEED.table }).getByRole('button', { name: 'Toggle row expanded' }).click();
  await expect(page.getByRole('row', { name: 'A field float32 dB', exact: true })).toBeVisible();
});

test('an unknown database links back to the list', async ({ page }) => {
  await page.goto('/a/vallen-datahub-app/databases/missing');
  await expect(page.getByText('Database missing not found')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Back to databases' }).click();
  await expect(page).toHaveURL(/\/databases$/);
});

test('the picker hides the built-in Grafana data source', async ({ page }) => {
  await page.goto('/a/vallen-datahub-app/databases');
  const picker = page.getByTestId('data-testid Data source picker select container');
  const combobox = picker.getByRole('combobox');
  await expect(combobox).toHaveAttribute('placeholder', 'Vallen DataHub');
  await combobox.click();
  await expect(page.getByRole('option', { name: /Vallen DataHub/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /-- Grafana --/ })).toHaveCount(0);
});

test('system tokens cannot be deleted', async ({ page }) => {
  await page.goto('/a/vallen-datahub-app/tokens');
  const reason = 'System tokens cannot be deleted.';
  const button = page.locator('tr', { hasText: '_admin' }).getByRole('button', { name: reason });
  await expect(button).toBeDisabled();
  await button.hover();
  await expect(page.getByRole('tooltip')).toHaveText(reason);
});

test('the landing page links to the tokens page', async ({ page }) => {
  await page.goto('/a/vallen-datahub-app');
  await page.getByRole('main').getByRole('link', { name: 'Tokens' }).click();
  await expect(page).toHaveURL(/\/a\/vallen-datahub-app\/tokens$/);
  await expect(page.locator('tr', { hasText: '_admin' })).toBeVisible();
});
