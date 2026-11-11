import { expect, test } from '@grafana/plugin-e2e';
import type { PanelQuery } from '../../src/datasource/types';
import { DATASOURCE, RANGE, SEED } from '../constants';

test('timeseries [time], avg(A), var(var(A))', async ({ request }) => {
  const query: PanelQuery = {
    refId: 'A',
    datasource: DATASOURCE,
    spec: {
      version: 1,
      ...SEED,
      dimensions: [{ kind: 'time' }],
      aggregations: [
        { column: 'A', fn: 'avg' },
        { column: 'var(A)', fn: 'var' },
      ],
    },
  };
  const res = await request.post('/api/ds/query', { data: { ...RANGE, queries: [{ ...query, intervalMs: 60_000 }] } });

  expect(res.status()).toBe(200);
  const { frames } = (await res.json()).results.A;
  expect(frames).toHaveLength(2);
  expect(frames[0]).toMatchObject({
    schema: {
      fields: [
        { name: 'time', type: 'time' },
        { name: 'avg(A)', type: 'number', config: { unit: 'dB' } },
      ],
    },
    data: { values: [[1577880000000], [20]] },
  });
  expect(frames[0].schema.meta).toMatchObject({ type: 'timeseries-multi', typeVersion: [0, 1] });
  expect(frames[1].schema.fields[1].config.unit).toBe('suffix:dB^2');
});

test('histogram [field A], count(A)', async ({ request }) => {
  const query: PanelQuery = {
    refId: 'A',
    datasource: DATASOURCE,
    spec: {
      version: 1,
      ...SEED,
      dimensions: [{ kind: 'field', column: 'A', buckets: { width: 10 } }],
      aggregations: [{ column: 'A', fn: 'count' }],
    },
  };
  const res = await request.post('/api/ds/query', { data: { ...RANGE, queries: [{ ...query, intervalMs: 60_000 }] } });

  expect(res.status()).toBe(200);
  const { frames } = (await res.json()).results.A;
  expect(frames).toHaveLength(1);
  expect(frames[0]).toMatchObject({
    schema: {
      meta: { type: 'histogram', preferredVisualisationPluginId: 'histogram' },
      fields: [{ name: 'xMin' }, { name: 'xMax' }, { name: 'count(A)' }],
    },
    data: {
      values: [
        [10, 20, 30],
        [20, 30, 40],
        [1, 1, 1],
      ],
    },
  });
});

test('heatmap [field A, field B], count(A)', async ({ request }) => {
  const query: PanelQuery = {
    refId: 'A',
    datasource: DATASOURCE,
    spec: {
      version: 1,
      ...SEED,
      dimensions: [
        { kind: 'field', column: 'A', buckets: { width: 10 } },
        { kind: 'field', column: 'B', buckets: { width: 1 } },
      ],
      aggregations: [{ column: 'A', fn: 'count' }],
    },
  };
  const res = await request.post('/api/ds/query', { data: { ...RANGE, queries: [{ ...query, intervalMs: 60_000 }] } });

  expect(res.status()).toBe(200);
  const { frames } = (await res.json()).results.A;
  expect(frames[0]).toMatchObject({
    schema: {
      meta: { type: 'heatmap-cells', preferredVisualisationPluginId: 'heatmap' },
      fields: [{ name: 'xMin' }, { name: 'yMin' }, { name: 'count(A)' }],
    },
    data: {
      values: [
        [10, 10, 20, 20, 30, 30],
        [1, 2, 1, 2, 1, 2],
        [1, null, 1, null, null, 1],
      ],
    },
  });
});
