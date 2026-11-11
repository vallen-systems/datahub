import { test, expect } from '@grafana/plugin-e2e';
import { TEST_IDS } from '../../src/components/test-ids';

test('saves the config and health-checks the configured URL', async ({ createDataSourceConfigPage, page }) => {
  const configPage = await createDataSourceConfigPage({ type: 'vallen-datahub-datasource' });

  await page.getByTestId(TEST_IDS.configEditor.url).fill('http://datahub.invalid');
  await page.getByTestId(TEST_IDS.configEditor.token).fill('secret-token');

  await expect(configPage.saveAndTest()).not.toBeOK();
  await expect(configPage).toHaveAlert('error', { hasText: 'datahub.invalid/v1/databases' });
});
