import { interpolateSpec } from './variables';
import { stubVariables } from './variables.stub';
import type { PanelQuery, TagFilter } from './types';

const query = (table: string, tags?: TagFilter, aggregate = '$column'): PanelQuery => ({
  refId: 'A',
  spec: {
    version: 1,
    database: 'plant-1',
    table,
    dimensions: [{ kind: 'time' }, { kind: 'field', column: '$column' }],
    aggregations: [{ column: aggregate, fn: 'avg' }],
    filters: tags && { tags },
  },
});

describe('interpolateSpec', () => {
  beforeEach(() =>
    stubVariables({
      table: 'engine',
      column: 'TEMP',
      sensor: 's1',
      sensors: ['s1', 's2'],
      fields: ['TEMP', 'RPM'],
      blank: '',
    })
  );

  test('passes literals through and resolves single-value variables, also inside text', () => {
    const tags = { sensor: '$sensor', loop: ['a', 'b'], name: 'sensor_$sensor', pair: '$sensor-$column' };
    expect(interpolateSpec(query('$table', tags, 'max_$column'), {}).spec).toMatchObject({
      database: 'plant-1',
      table: 'engine',
      filters: { tags: { sensor: 's1', loop: ['a', 'b'], name: 'sensor_s1', pair: 's1-TEMP' } },
      dimensions: [{ kind: 'time' }, { kind: 'field', column: 'TEMP' }],
      aggregations: [{ column: 'max_TEMP', fn: 'avg' }],
    });
  });

  test('flattens multi-value variables into one list', () => {
    expect(interpolateSpec(query('engine', { sensor: ['$sensors', 's3'] }), {}).spec.filters).toEqual({
      tags: { sensor: ['s1', 's2', 's3'] },
    });
  });

  test('applies an aggregation to each column of a multi-value variable', () => {
    expect(interpolateSpec(query('engine', undefined, '$fields'), {}).spec.aggregations).toEqual([
      { column: 'TEMP', fn: 'avg' },
      { column: 'RPM', fn: 'avg' },
    ]);
  });

  test.each([query('engine', { sensor: 'sensor_$sensors' }), query('engine', undefined, 'max_$fields')])(
    'rejects a multi-value variable inside literal text (%#)',
    (mixed) => {
      expect(() => interpolateSpec(mixed, {})).toThrow('a multi-value variable must stand alone');
    }
  );

  test('drops a filter whose variable has no value', () => {
    expect(interpolateSpec(query('engine', { sensor: '$blank' }), {}).spec.filters).toBeUndefined();
  });

  test('leaves a query without a spec as is', () => {
    const bare = { refId: 'A' } as PanelQuery;
    expect(interpolateSpec(bare, {})).toBe(bare);
  });
});
