import { defineConfig } from '@playwright/test';
import base from './playwright.config';

const projects = base.projects ?? [];
const project = (name: string) => projects.find((p) => p.name === name)!;

/** The demo journey's screenshots, against the E2E stack. Apart from `playwright.config.ts`, so E2E and CI skip it. */
export default defineConfig({
  ...base,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  projects: [
    project('auth'),
    {
      name: 'screenshots',
      testDir: './tests/screenshots',
      testMatch: '*.screenshots.ts',
      use: {
        ...project('ui').use,
        viewport: { width: 1600, height: 1000 },
        deviceScaleFactor: 2,
        // As on the dashboard; Grafana's default follows the browser.
        timezoneId: 'UTC',
      },
      // Not `stack`: its seed must not show.
      dependencies: ['auth'],
    },
  ],
});
