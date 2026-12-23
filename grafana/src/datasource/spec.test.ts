import { aggregationOf, canAdd, presetsFor } from './spec';
import type { Column, Dimension, QuerySpec } from './types';

const spec = (over: Partial<QuerySpec> = {}): QuerySpec => ({
  version: 1,
  database: 'plant-1',
  table: 'engine',
  dimensions: [],
  aggregations: [{ column: 'TEMP', fn: 'avg' }],
  ...over,
});

const TIME: Dimension = { kind: 'time' };
const field = (c: string): Dimension => ({ kind: 'field', column: c });
const tag = (c: string): Dimension => ({ kind: 'tag', column: c });

describe('canAdd', () => {
  test('admits one time dimension', () => {
    expect(canAdd([], 'time')).toBe(true);
    expect(canAdd([TIME], 'time')).toBe(false);
    expect(canAdd([field('rpm'), field('load')], 'time')).toBe(false);
  });

  test('admits two field dimensions, and one beside time', () => {
    expect(canAdd([field('rpm')], 'field')).toBe(true);
    expect(canAdd([field('rpm'), field('load')], 'field')).toBe(false);
    expect(canAdd([TIME, field('rpm')], 'field')).toBe(false);
  });

  test('keeps admitting tags, which the column list bounds', () => {
    expect(canAdd([TIME, field('rpm'), tag('sensor')], 'tag')).toBe(true);
  });
});

describe('presetsFor', () => {
  const columns: Column[] = [
    { name: 'TEMP', kind: 'field', type: 'float64' },
    { name: 'RPM', kind: 'field', type: 'float64' },
    { name: 'sensor', kind: 'tag', type: 'string' },
  ];

  test('stamps a whole spec, keeping the table binding', () => {
    const histogram = presetsFor(spec({ dimensions: [], aggregations: [] }), columns).find(
      (p) => p.label === 'Histogram'
    );
    expect(histogram?.spec).toMatchObject({
      database: 'plant-1',
      table: 'engine',
      dimensions: [{ kind: 'field', column: 'TEMP' }],
      aggregations: [{ column: 'TEMP', fn: 'count' }],
    });
  });

  test('pins the format only where the inferred one is not what the preset means', () => {
    const presets = presetsFor(spec(), columns);
    expect(presets.find((p) => p.label === 'Heatmap over time')?.format).toBe('heatmap');
    expect(presets.find((p) => p.label === 'Timeseries')?.format).toBeUndefined();
  });

  test('offers only what the table can answer', () => {
    const oneField: Column[] = [{ name: 'TEMP', kind: 'field', type: 'float64' }];
    const labels = presetsFor(spec(), oneField).map((p) => p.label);
    expect(labels).not.toContain('Per-tag timeseries');
    expect(labels).not.toContain('Heatmap');
    expect(presetsFor(spec(), [{ name: 'sensor', kind: 'tag', type: 'string' }])).toEqual([]);
  });
});

describe('aggregationOf', () => {
  test('keeps the function off a raw column, and forces its own off a pre-aggregated one', () => {
    const columns: Column[] = [
      { name: 'TEMP', kind: 'field', type: 'float64' },
      { name: 'tmin', kind: 'field', type: 'float64', preAggregateFn: 'min' },
    ];
    expect(aggregationOf(columns, 'TEMP', 'max')).toEqual({ column: 'TEMP', fn: 'max' });
    expect(aggregationOf(columns, 'tmin', 'max')).toEqual({ column: 'tmin', fn: 'min' });
  });
});
