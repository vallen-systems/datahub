import type { PluginOptions } from '@grafana/plugin-e2e';
import { defineConfig, devices } from '@playwright/test';
import path, { dirname } from 'node:path';
import { hostPort } from './tests/stack.mts';

process.loadEnvFile(path.join(__dirname, '.env.e2e'));

// Look up ports on every config load, as `e2e:up` may change them and `--ui` reloads in place.
// Workers (Playwright sets `TEST_WORKER_INDEX`) inherit them from the runner.
if (!process.env.TEST_WORKER_INDEX) {
  process.env.GRAFANA_PORT = hostPort(__dirname, 'grafana', 3000);
  process.env.DATAHUB_PORT = hostPort(__dirname, 'server', 8000);
}

const pluginE2eAuth = `${dirname(require.resolve('@grafana/plugin-e2e'))}/auth`;

/**
 * Lets the built-in `request` fixture call Grafana's API as admin. Not on `ui`: it would reach the browser too.
 */
const GRAFANA_ADMIN = {
  extraHTTPHeaders: { Authorization: `Basic ${Buffer.from('admin:admin').toString('base64')}` },
};

const UI = { ...devices['Desktop Chrome'], storageState: 'playwright/.auth/admin.json' };

export default defineConfig<PluginOptions>({
  // Only setup writes to shared data; the admin tests write only their own. Parallel workers are safe.
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // More parallel browsers time out against one Grafana, or with other checkouts' stacks running.
  workers: process.env.CI ? 1 : 2,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${process.env.GRAFANA_PORT}`,
    openFeature: { flags: { splashScreen: false } },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'stack', testDir: './tests', testMatch: 'stack.setup.ts', use: GRAFANA_ADMIN },
    {
      name: 'auth',
      testDir: pluginE2eAuth,
      testMatch: [/.*\.js/],
    },
    { name: 'api', testDir: './tests/api', use: GRAFANA_ADMIN, dependencies: ['stack'] },
    // Needs no DataHub server, so it runs without the seed.
    { name: 'config', testDir: './tests/ui', testMatch: 'datasource-config.test.ts', use: UI, dependencies: ['auth'] },
    {
      name: 'ui',
      testDir: './tests/ui',
      testIgnore: 'datasource-config.test.ts',
      use: UI,
      dependencies: ['stack', 'auth'],
    },
  ],
});
