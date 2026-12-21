import type { DataFrameJSON } from '@grafana/data';
import { expect, test } from '@grafana/plugin-e2e';
import type { APIRequestContext } from '@playwright/test';
import type { PanelQuery, QuerySpec } from '../../src/datasource/types';
import { DATASOURCE, RANGE, SEED } from '../constants';

const SLACK = 3600;

/**
 * Alert queries take seconds before now: the seed's window plus `SLACK` on each side. Grafana resolves the range
 * against its own clock, which may differ from the host's; `e2e` holds only the seed, so a wide window changes nothing
 * and stays far under the 43200 default data points.
 */
function relativeTimeRange() {
  const now = Date.now();
  return {
    from: Math.ceil((now - Number(RANGE.from)) / 1000) + SLACK,
    to: Math.floor((now - Number(RANGE.to)) / 1000) - SLACK,
  };
}

function alertQuery(model: PanelQuery) {
  return { refId: model.refId, datasourceUid: DATASOURCE.uid, relativeTimeRange: relativeTimeRange(), model };
}

function reduceLast(refId: string, expression: string) {
  return { refId, datasourceUid: '__expr__', model: { refId, type: 'reduce', expression, reducer: 'last' } };
}

function thresholdGt(refId: string, expression: string, threshold: number) {
  const conditions = [{ evaluator: { type: 'gt', params: [threshold] } }];
  return { refId, datasourceUid: '__expr__', model: { refId, type: 'threshold', expression, conditions } };
}

/** Grafana's count of our successful expression queries, by frame path: dataplane or legacy fallback. */
async function sseQueryCounts(request: APIRequestContext) {
  const res = await request.get('/metrics');
  expect(res.ok(), '/metrics unavailable').toBe(true);
  const metrics = (await res.text()).split('\n');
  const count = (dataplane: boolean) => {
    const series = `grafana_sse_ds_queries_total{dataplane="${dataplane}",datasource_type="${DATASOURCE.type}",error="success"} `;
    return Number(metrics.find((l) => l.startsWith(series))?.slice(series.length) ?? 0);
  };
  return { dataplane: count(true), fallback: count(false) };
}

/** Evaluates a rule's queries. Every frame we return must take the dataplane path. */
async function evaluate(request: APIRequestContext, data: object) {
  const before = await sseQueryCounts(request);
  const res = await request.post('/api/v1/eval', { data });
  expect(res.status()).toBe(200);
  // The counters are global, so parallel tests may add to them too.
  const after = await sseQueryCounts(request);
  expect(after.dataplane).toBeGreaterThan(before.dataplane);
  expect(after.fallback).toBe(before.fallback);
  return (await res.json()).results;
}

/** [labels, value] per alert instance, sorted by labels. */
function instances(frames: DataFrameJSON[]) {
  return frames
    .map((f) => [f.schema?.fields[0]?.labels, f.data?.values[0]?.[0]])
    .sort(([a], [b]) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

test('alert eval drops the view', async ({ request }) => {
  // On a panel, this view turns the frame into heatmap cells.
  const query: PanelQuery = {
    refId: 'A',
    datasource: DATASOURCE,
    spec: {
      version: 1,
      ...SEED,
      dimensions: [{ kind: 'time' }, { kind: 'field', column: 'A', buckets: { width: 10 } }],
      aggregations: [{ column: 'A', fn: 'count' }],
    },
    view: { format: 'heatmap' },
  };
  const { A } = await evaluate(request, { data: [alertQuery(query)], condition: 'A' });

  expect(A.status).toBe(200);
  expect(A.frames[0].schema.meta?.type).toBe('timeseries-multi');
  expect(A.frames[0].schema.fields[0]).toMatchObject({ name: 'time', type: 'time' });
});

test('threshold fires', async ({ request }) => {
  const query: PanelQuery = {
    refId: 'A',
    datasource: DATASOURCE,
    spec: { version: 1, ...SEED, dimensions: [{ kind: 'time' }], aggregations: [{ column: 'A', fn: 'avg' }] },
  };
  const { C } = await evaluate(request, {
    data: [alertQuery(query), reduceLast('B', 'A'), thresholdGt('C', 'B', 25)],
    condition: 'C',
  });

  // A threshold yields one number field: 1 fires, 0 doesn't.
  expect(C.frames[0].data.values).toEqual([[1]]);
});

/** No time axis: numeric frames, thresholded at 15 without a reduce. */
function numericEval(spec: QuerySpec, range = relativeTimeRange()) {
  const query: PanelQuery = { refId: 'A', datasource: DATASOURCE, spec };
  return {
    data: [{ ...alertQuery(query), relativeTimeRange: range }, thresholdGt('B', 'A', 15)],
    condition: 'B',
  };
}

const AVG_A: QuerySpec = { version: 1, ...SEED, dimensions: [], aggregations: [{ column: 'A', fn: 'avg' }] };

test('a number with no time axis reads as a number', async ({ request }) => {
  const { B } = await evaluate(request, numericEval(AVG_A));

  // avg(A) is 20.
  expect(B.frames[0].data.values).toEqual([[1]]);
});

test('a tag breakout reads as one number per tag value', async ({ request }) => {
  const spec: QuerySpec = { ...AVG_A, dimensions: [{ kind: 'tag', column: 'CHAN' }] };
  const { A, B } = await evaluate(request, numericEval(spec));

  expect(instances(A.frames)).toEqual([
    [{ CHAN: '1' }, 15],
    [{ CHAN: '2' }, 30],
  ]);
  expect(instances(B.frames)).toEqual([
    [{ CHAN: '1' }, 0],
    [{ CHAN: '2' }, 1],
  ]);
});

test('an empty range is no data, not an error', async ({ request }) => {
  const { B } = await evaluate(request, numericEval(AVG_A, { from: 600, to: 0 }));

  expect(B.error).toBeUndefined();
  expect(B.frames).toMatchObject([{ schema: { name: 'no data', fields: [] } }]);
});

test('a series missing a bucket reduces over its own rows, not to NaN', async ({ request }) => {
  // B is 1 at 12:00:00 and :01, 2 at :02: per second, each series misses a bucket the other holds.
  const query: PanelQuery = {
    refId: 'A',
    datasource: DATASOURCE,
    spec: {
      version: 1,
      ...SEED,
      dimensions: [{ kind: 'time' }, { kind: 'field', column: 'B', buckets: { width: 1 } }],
      aggregations: [{ column: 'A', fn: 'avg' }],
    },
  };
  const { B } = await evaluate(request, {
    data: [{ ...alertQuery(query), model: { ...query, intervalMs: 1000 } }, reduceLast('B', 'A')],
    condition: 'B',
  });

  expect(instances(B.frames)).toEqual([
    [{ B: '1' }, 20],
    [{ B: '2' }, 30],
  ]);
});
