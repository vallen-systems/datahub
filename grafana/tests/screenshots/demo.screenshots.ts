import { expect, test } from '@grafana/plugin-e2e';
import type { Locator, Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PanelQuery } from '../../src/datasource/types';
import { DATASOURCE } from '../constants';

const ROOT = path.join(__dirname, '..', '..', '..');
const DEMO_DIR = path.join(ROOT, 'demo');
const IMAGES_DIR = path.join(ROOT, 'docs', 'images');
const DATABASE = 'demo';
const TOKEN_NAME = `${DATABASE}-uploader`;
const DASHBOARD_UID = 'ae-plate-demo';
const EXPLORER_UID = 'ae-field-explorer';
const DASHBOARD_FILES = ['grafana-dashboard-plate.json', 'grafana-dashboard-field-explorer.json'];
const FOLDER = { uid: 'demo', title: 'Demo' };
const RULE_UID = 'demo-hit-amplitude';
/** What the admin pages show instead of what changes per run, and of the secret. */
const SHOWN = {
  createdAt: '2021-02-22T15:45:00.000Z',
  lastUsedAgoMs: 2 * 60_000,
  secret: 'dh_DEMO-not-a-real-secret-',
};
/** The admin pages' calls, through the data source's resource proxy. */
const ADMIN_API = /\/api\/datasources\/uid\/[^/]+\/resources\/(databases|tokens)/;
const LIGHT = new URLSearchParams({ theme: 'light' });
const TEN_YEARS_S = 10 * 365 * 86_400;
/** Around a shot's regions, in CSS pixels. */
const MARGIN = 16;

const demoJson = async (file: string) => JSON.parse(await readFile(path.join(DEMO_DIR, file), 'utf8'));

/** The box around all elements of `regions`, with a margin, within the viewport. */
async function around(page: Page, regions: Locator[]) {
  const elements = (await Promise.all(regions.map((r) => r.all()))).flat();
  expect(elements.length, `none of ${regions.join(', ')}`).toBeGreaterThan(0);
  const boxes = (await Promise.all(elements.map((e) => e.boundingBox()))).filter((b) => b !== null);
  const { width, height } = page.viewportSize()!;
  const x = Math.max(0, Math.min(...boxes.map((b) => b.x)) - MARGIN);
  const y = Math.max(0, Math.min(...boxes.map((b) => b.y)) - MARGIN);
  const right = Math.min(width, Math.max(...boxes.map((b) => b.x + b.width)) + MARGIN);
  const bottom = Math.min(height, Math.max(...boxes.map((b) => b.y + b.height)) + MARGIN);
  return { x, y, width: right - x, height: bottom - y };
}

/** Saves `regions`, or else the viewport, as `docs/images/grafana-<name>.png`. */
async function shoot(page: Page, name: string, ...regions: Locator[]) {
  // Off any element, so no hover tooltip shows.
  await page.mouse.move(0, 0);
  await expect(page.getByText('No data', { exact: true })).toHaveCount(0);
  // Drawers slide in. Infinite animations are spinners; cancelled ones reject.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined))
    )
  );
  const clip = regions.length > 0 ? await around(page, regions) : undefined;
  const png = await page.screenshot({ animations: 'disabled', clip });
  // Windows briefly locks a file another process (indexer, image viewer) is reading.
  await expect(() => writeFile(path.join(IMAGES_DIR, `grafana-${name}.png`), png)).toPass({ timeout: 10_000 });
}

/** A variable editor's header, preview and query, without the options below. */
function variableForm(page: Page) {
  const dialog = page.getByRole('dialog');
  return [
    dialog.getByRole('heading').first(),
    dialog.getByRole('button', { name: 'Run query' }),
    // The query's last field, Column kind.
    dialog.locator('label', { hasText: /^Tags$/ }),
  ];
}

/** A dashboard's panels. */
function panels(page: Page) {
  return page.getByTestId(/^data-testid Panel header /);
}

/** Scrolls `of` to the top, clear of Grafana's top bar, which overlays the page. */
async function scrollToTop(of: Locator) {
  await of.evaluate((e) => {
    e.style.scrollMarginTop = '80px';
    e.scrollIntoView();
  });
}

/** A query of the demo database's hits table: the maximum amplitude per `dimensions`. */
function hitsQuery(dimensions: PanelQuery['spec']['dimensions']): PanelQuery {
  return {
    refId: 'A',
    datasource: DATASOURCE,
    spec: { version: 1, database: DATABASE, table: '2', dimensions, aggregations: [{ column: 'A', fn: 'max' }] },
  };
}

/** Waits until at least `count` plots have drawn and no panel is loading. */
async function panelsLoaded(page: Page, count = 1) {
  await expect(page.locator('.u-over').nth(count - 1)).toBeVisible();
  await expect(page.getByLabel('Panel loading bar')).toHaveCount(0);
}

test('demo journey', async ({ page, playwright }) => {
  test.setTimeout(120_000);
  const grafana = await playwright.request.newContext({
    baseURL: `http://127.0.0.1:${process.env.GRAFANA_PORT}`,
    extraHTTPHeaders: { Authorization: `Basic ${Buffer.from('admin:admin').toString('base64')}` },
  });
  // The docked menu shows where each shot is.
  await page.addInitScript(() => localStorage.setItem('grafana.navigation.docked', 'true'));
  let secret = '';
  // Same pictures every run, and no secret in them.
  await page.route(ADMIN_API, async (route) => {
    const response = await route.fetch();
    if (!response.headers()['content-type']?.includes('json')) {
      return route.fulfill({ response });
    }
    const json = JSON.stringify(await response.json(), (key, value) => {
      switch (key) {
        case 'createdAt':
          return SHOWN.createdAt;
        case 'lastUsedAt':
          return value && new Date(Date.now() - SHOWN.lastUsedAgoMs).toISOString();
        case 'secret':
          secret = value;
          return SHOWN.secret.padEnd(value.length, 'x');
        default:
          return value;
      }
    });
    await route.fulfill({ response, body: json });
  });
  const datahub = await playwright.request.newContext({
    baseURL: `http://127.0.0.1:${process.env.DATAHUB_PORT}`,
    extraHTTPHeaders: { Authorization: `Bearer ${process.env.DATAHUB_TOKEN}` },
  });

  await test.step('start from nothing', async () => {
    // E2E's seed too: its next run recreates it.
    const { items: tokens }: { items: Array<{ name: string; permissions: string[] }> } = await (
      await datahub.get('/v1/tokens?limit=1000')
    ).json();
    for (const { name } of tokens.filter((t) => !t.permissions.includes('admin'))) {
      expect((await datahub.delete(`/v1/tokens/${name}`)).status()).toBe(204);
    }
    const { items: databases }: { items: Array<{ name: string }> } = await (
      await datahub.get('/v1/databases?limit=1000')
    ).json();
    for (const { name } of databases) {
      expect((await datahub.delete(`/v1/databases/${name}`)).status()).toBe(204);
    }
    expect([204, 404]).toContain((await grafana.delete(`/api/v1/provisioning/alert-rules/${RULE_UID}`)).status());
    for (const uid of [DASHBOARD_UID, EXPLORER_UID]) {
      expect([200, 404]).toContain((await grafana.delete(`/api/dashboards/uid/${uid}`)).status());
    }
  });

  await test.step('connect the data source', async () => {
    await page.goto(`/connections/datasources/edit/${DATASOURCE.uid}?${LIGHT}`);
    // Provisioned, so "Test" instead of "Save & test".
    await page.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(page.getByTestId('data-testid Alert success')).toBeVisible();
    await shoot(page, 'setup-datasource');
  });

  await test.step('find the admin app', async () => {
    await page.goto(`/a/vallen-datahub-app?${LIGHT}`);
    await page.getByLabel('Collapse section: Connections').click();
    await page.getByLabel('Expand section: Administration').click();
    await page.getByLabel('Expand section: Vallen DataHub').click();
    await expect(
      page.getByTestId('data-testid navigation mega-menu').getByRole('link', { name: 'Tokens' })
    ).toBeVisible();
    await expect(page.getByText('Manage databases that hold your tables and data')).toBeVisible();
    await shoot(page, 'admin-menu');
  });

  await test.step('create the database', async () => {
    await page.goto(`/a/vallen-datahub-app/databases?${LIGHT}`);
    // The empty list offers one too.
    await page.getByRole('button', { name: 'New database' }).first().click();
    await page.getByRole('textbox', { name: /^Name\b/ }).fill(DATABASE);
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByText(`Database ${DATABASE} created`)).toBeVisible();
    // Gone, so it doesn't cover the next shot.
    await expect(page.getByTestId('data-testid Alert success')).toHaveCount(0, { timeout: 15_000 });
  });

  await test.step('create its write token', async () => {
    await page.locator('tr', { hasText: DATABASE }).getByRole('link', { name: 'Token', exact: true }).click();
    await page.getByRole('textbox', { name: /^Name\b/ }).fill(TOKEN_NAME);
    await shoot(page, 'admin-token-create');
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('textbox', { name: 'Secret' })).toHaveValue(new RegExp(`^${SHOWN.secret}`));
    await shoot(page, 'admin-token-secret');
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
  });

  await test.step('upload as the client', async () => {
    const uploader = await playwright.request.newContext({
      baseURL: `http://127.0.0.1:${process.env.DATAHUB_PORT}`,
      extraHTTPHeaders: { Authorization: `Bearer ${secret}` },
    });
    const setup = await uploader.post('/upload/vjson/v1/setup', { data: await demoJson('vjson-setup.json') });
    expect(setup.status()).toBe(201);
    const data = await uploader.post('/upload/vjson/v1/data', { data: await demoJson('vjson-data.json') });
    expect(data.status()).toBe(201);
    await uploader.dispose();
  });

  await test.step('see the tables', async () => {
    await page.goto(`/a/vallen-datahub-app/databases/${DATABASE}?${LIGHT}`);
    await page
      .getByRole('row')
      .filter({ has: page.getByRole('cell', { name: 'PlateHits', exact: true }) })
      .getByRole('button', { name: 'Toggle row expanded' })
      .click();
    await expect(page.getByRole('row', { name: /^CHAN tag/ })).toBeVisible();
    await shoot(page, 'admin-database-tables');
  });

  await test.step('query in Explore', async () => {
    await page.unrouteAll();
    const query = hitsQuery([{ kind: 'time' }, { kind: 'tag', column: 'CHAN' }]);
    // The dashboards' range.
    const { time: range } = await demoJson('grafana-dashboard-plate.json');
    const panes = { a: { datasource: DATASOURCE.uid, queries: [query], range } };
    await page.goto(
      `/explore?${new URLSearchParams({ schemaVersion: '1', panes: JSON.stringify(panes), theme: 'light' })}`
    );
    await page.getByLabel('Collapse section: Administration').click();
    await panelsLoaded(page);
    await page.getByRole('radio', { name: 'Points' }).click();
    await shoot(page, 'query-editor', page.getByTestId('data-testid Query editor row'), page.locator('.u-over'));
  });

  await test.step('import the finished dashboard', async () => {
    expect([200, 409, 412]).toContain((await grafana.post('/api/folders', { data: FOLDER })).status());

    await page.goto(`/dashboard/import?${LIGHT}`);
    await page.locator('input[type="file"]').setInputFiles(path.join(DEMO_DIR, 'grafana-dashboard-plate.json'));
    await page.getByRole('combobox', { name: 'Select a data source' }).click();
    await page.getByRole('option', { name: /Vallen DataHub/ }).click();
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
    await shoot(
      page,
      'dashboard-import',
      page.getByRole('heading', { name: 'Import dashboard' }),
      page.getByRole('main').getByRole('textbox').first(),
      page.getByRole('button', { name: 'Import', exact: true })
    );

    for (const file of DASHBOARD_FILES) {
      const res = await grafana.post('/api/dashboards/import', {
        data: {
          dashboard: await demoJson(file),
          overwrite: true,
          folderUid: FOLDER.uid,
          inputs: [{ name: 'DS_DATAHUB', type: 'datasource', pluginId: DATASOURCE.type, value: DATASOURCE.uid }],
        },
      });
      expect(res.status()).toBe(200);
    }

    await page.goto(`/d/${DASHBOARD_UID}?${LIGHT}`);
    await panelsLoaded(page, 3);
    await shoot(page, 'dashboard-plate', panels(page));
  });

  await test.step('explore fields with variables', async () => {
    await page.goto(`/d/${EXPLORER_UID}?${LIGHT}&var-table=2&var-field=A`);
    await panelsLoaded(page, 3);
    await expect(page.getByTestId('data-testid Panel status error')).toHaveCount(0);
    await shoot(
      page,
      'dashboard-field-explorer',
      page.getByTestId(/^data-testid Dashboard template variables submenu Label /),
      panels(page)
    );

    await page.goto(`/d/${EXPLORER_UID}?${LIGHT}&var-table=2&var-field=A&editview=variables`);
    await page.getByRole('button', { name: 'Take me there' }).click();
    const item = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'field', exact: true }) });
    await item.getByRole('button', { name: 'field', exact: true }).click();
    await item.hover();
    await item.getByTestId(/element-edit edit button/).click();
    await page.getByRole('button', { name: 'Open variable editor' }).click();
    await expect(page.getByText(/^Preview of values \(4\)$/)).toBeVisible();
    // The backdrop fades in after the dialog shows.
    await page.waitForFunction(() =>
      [...document.querySelectorAll('div')].some((e) => {
        const style = getComputedStyle(e);
        return style.position === 'fixed' && e.offsetWidth >= innerWidth - 1 && style.opacity === '1';
      })
    );
    await shoot(page, 'variable-field', ...variableForm(page));
  });

  await test.step('create an alert rule', async () => {
    const rule = {
      uid: RULE_UID,
      title: 'Hit amplitude above 95 dB',
      folderUID: FOLDER.uid,
      ruleGroup: 'AE plate',
      condition: 'B',
      for: '0s',
      noDataState: 'NoData',
      execErrState: 'Error',
      data: [
        {
          refId: 'A',
          datasourceUid: DATASOURCE.uid,
          // The data is from 2021: reach back far enough that the preview shows it.
          relativeTimeRange: { from: TEN_YEARS_S, to: 0 },
          model: hitsQuery([{ kind: 'tag', column: 'CHAN' }]),
        },
        {
          refId: 'B',
          datasourceUid: '__expr__',
          model: {
            refId: 'B',
            type: 'threshold',
            expression: 'A',
            conditions: [{ evaluator: { type: 'gt', params: [95] } }],
          },
        },
      ],
    };
    // Without provenance, so the rule editor opens it editable.
    const headers = { 'X-Disable-Provenance': 'true' };
    const res = await grafana.post('/api/v1/provisioning/alert-rules', { data: rule, headers });
    expect(res.status(), await res.text()).toBe(201);

    await page.goto(`/alerting/${RULE_UID}/edit?${LIGHT}`);
    await expect(page.getByRole('textbox', { name: 'name' })).toHaveValue(rule.title);
    await expect(page.getByText('Aggregations', { exact: true })).toBeVisible();
    await page.getByTestId('data-testid alert-rule preview-button').click();
    await expect(page.getByText('Firing').first()).toBeVisible();
    await scrollToTop(page.getByTestId('data-testid alert-rule step-2'));
    await shoot(page, 'alert-query');
    await scrollToTop(page.getByRole('heading', { name: 'Expressions' }));
    await shoot(page, 'alert-condition');
  });

  await grafana.dispose();
  await datahub.dispose();
});
