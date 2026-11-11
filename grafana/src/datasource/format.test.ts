import { alertNotice, formatsFor, inferFormat } from './format';
import type { Aggregation, Dimension, QuerySpec } from './types';

const AVG: Aggregation = { column: 'temp', fn: 'avg' };

const spec = (dimensions: Dimension[], aggregations: Aggregation[] = [AVG]): QuerySpec => ({
  version: 1,
  database: 'plant-1',
  table: 'engine',
  dimensions,
  aggregations,
});

const field = (width?: number): Dimension => ({
  kind: 'field',
  column: 'rpm',
  buckets: width === undefined ? undefined : { width },
});
const TAG: Dimension = { kind: 'tag', column: 'sensor' };
const TIME: Dimension = { kind: 'time' };

describe('inferFormat', () => {
  test.each<[string, QuerySpec, string]>([
    ['no dimensions', spec([]), 'timeseries'],
    ['a tag alone', spec([TAG]), 'timeseries'],
    ['time', spec([TIME]), 'timeseries'],
    ['time and a field', spec([TIME, field()]), 'timeseries'],
    ['one field', spec([field()]), 'histogram'],
    ['one field and a tag', spec([field(), TAG]), 'histogram'],
    ['two fields', spec([field(), { kind: 'field', column: 'load' }]), 'heatmap'],
    ['two fields and a tag', spec([field(), { kind: 'field', column: 'load' }, TAG]), 'table'],
    [
      'two fields and two aggregations',
      spec([field(), { kind: 'field', column: 'load' }], [AVG, { column: 'temp', fn: 'min' }]),
      'table',
    ],
  ])('%s → %s', (_, s, expected) => {
    expect(inferFormat(s)).toBe(expected);
  });
});

describe('formatsFor', () => {
  test('offers the heatmap override over time and a field', () => {
    expect(formatsFor(spec([TIME, field()])).sort()).toEqual(['heatmap', 'table', 'timeseries']);
  });

  test('offers no timeseries and no heatmap over a lone field', () => {
    expect(formatsFor(spec([field()])).sort()).toEqual(['histogram', 'table']);
  });
});

describe('alertNotice', () => {
  test.each<[string, Dimension[]]>([
    ['no dimensions', []],
    ['a tag', [TAG]],
    ['time', [TIME]],
    ['time and a tag', [TIME, TAG]],
  ])('%s is alertable', (_, dimensions) => {
    expect(alertNotice(spec(dimensions))).toBeNull();
  });

  test('warns of new instances over time and a field, width or not', () => {
    expect(alertNotice(spec([TIME, field()]))).toContain('new alert instance');
    expect(alertNotice(spec([TIME, field(10)]))).toContain('new alert instance');
  });

  test.each<[string, Dimension[]]>([
    ['no dimensions', []],
    ['time and a field', [TIME, field()]],
  ])('refuses more than one aggregation: %s', (_, dimensions) => {
    expect(alertNotice(spec(dimensions, [AVG, AVG]))).toContain('one aggregation per query');
  });

  test('refuses a shape with no time axis', () => {
    expect(alertNotice(spec([field()]))).toContain('no time axis');
  });
});
