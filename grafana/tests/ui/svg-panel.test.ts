import { expect, test } from '@grafana/plugin-e2e';

test("the SVG's <style> stays in the panel, and hovering a node still shows its tooltip", async ({ page, request }) => {
  const content =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">' +
    '<style>body { visibility: hidden }</style><rect id="n" width="10" height="10"/></svg>';
  const dashboard = await request.post('/api/dashboards/db', {
    data: {
      overwrite: true,
      dashboard: {
        uid: 'e2e-svg',
        title: 'e2e svg',
        panels: [
          {
            id: 1,
            type: 'vallen-svg-panel',
            title: 'svg panel',
            gridPos: { x: 0, y: 0, w: 12, h: 8 },
            options: {
              svg: { filename: 'a.svg', content },
              nodes: [{ nodeId: 'n', name: 'Pump', base: {}, thresholds: [] }],
            },
          },
        ],
      },
    },
  });
  expect(dashboard.status()).toBe(200);

  await page.goto('/d/e2e-svg');
  await expect(page.getByText('svg panel')).toBeVisible();
  await page.locator('#n').hover();
  await expect(page.getByText('Pump', { exact: true })).toBeVisible();
});
