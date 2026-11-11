import { evaluateThresholds, findField, pickLastNonNull, resolveRules } from './evaluate';
import type { BaseRule, NodeRule, ThresholdRule } from './types';
import { FieldType, toDataFrame, type DataFrame, type Field } from '@grafana/data';

const BASE: BaseRule = { fillColor: 'green' };
const YELLOW: ThresholdRule = { value: 50, fillColor: 'yellow' };
const RED: ThresholdRule = { value: 80, fillColor: 'red' };

describe('pickLastNonNull', () => {
  test('returns the last non-null number', () => {
    expect(pickLastNonNull([1, null, 2, null, null])).toBe(2);
  });
  test('returns null when all values are null', () => {
    expect(pickLastNonNull([null, null])).toBeNull();
  });
  test('returns null for empty/undefined input', () => {
    expect(pickLastNonNull([])).toBeNull();
    expect(pickLastNonNull(undefined)).toBeNull();
  });
  test('skips NaN values', () => {
    expect(pickLastNonNull([1, NaN])).toBe(1);
  });
});

describe('findField', () => {
  const makeFrame = (fieldNames: string[]): DataFrame => ({
    fields: fieldNames.map((name) => ({ name, type: FieldType.number, values: [], config: {} }) as Field),
    length: 0,
  });

  test('returns the first matching field across frames', () => {
    const a = makeFrame(['a', 'temp']);
    const b = makeFrame(['temp', 'pressure']);
    expect(findField([a, b], 'temp')?.frame).toBe(a);
  });
  test('tells series of a tag breakout apart by display name', () => {
    const series = ['1', '2'].map((chan) =>
      toDataFrame({ fields: [{ name: 'avg(amp)', type: FieldType.number, values: [Number(chan)], labels: { chan } }] })
    );
    expect(findField(series, 'avg(amp) 2')?.frame).toBe(series[1]);
    expect(findField(series, 'avg(amp)')?.frame).toBe(series[0]);
  });
  test('returns undefined when no field matches', () => {
    expect(findField([makeFrame(['a'])], 'b')).toBeUndefined();
  });
});

describe('evaluateThresholds', () => {
  test('returns the base when value is null', () => {
    expect(evaluateThresholds(null, BASE, [YELLOW, RED])).toBe(BASE);
  });

  test('returns the base when no threshold matches', () => {
    expect(evaluateThresholds(40, BASE, [YELLOW, RED])).toBe(BASE);
  });

  test('returns the highest threshold whose value <= input', () => {
    expect(evaluateThresholds(50, BASE, [YELLOW, RED])).toBe(YELLOW);
    expect(evaluateThresholds(60, BASE, [YELLOW, RED])).toBe(YELLOW);
    expect(evaluateThresholds(80, BASE, [YELLOW, RED])).toBe(RED);
    expect(evaluateThresholds(100, BASE, [YELLOW, RED])).toBe(RED);
  });

  test('handles unsorted input', () => {
    expect(evaluateThresholds(60, BASE, [RED, YELLOW])).toBe(YELLOW);
    expect(evaluateThresholds(100, BASE, [RED, YELLOW])).toBe(RED);
  });

  test('returns the base when the threshold list is empty', () => {
    expect(evaluateThresholds(50, BASE, [])).toBe(BASE);
  });

  test('treats negative thresholds correctly', () => {
    const cold: ThresholdRule = { value: -10, fillColor: 'blue' };
    expect(evaluateThresholds(-5, BASE, [cold])).toBe(cold);
    expect(evaluateThresholds(-20, BASE, [cold])).toBe(BASE);
  });
});

describe('resolveRules', () => {
  const makeFrame = (fieldName: string, values: Array<number | null>): DataFrame => ({
    name: 'F',
    fields: [{ name: fieldName, type: FieldType.number, values, config: {} } as Field],
    length: values.length,
  });

  const baseRule = (over: Partial<NodeRule> = {}): NodeRule => ({
    nodeId: 'n',
    base: { fillColor: 'green' },
    thresholds: [YELLOW, RED],
    ...over,
  });

  test('drops rules with no nodeId', () => {
    expect(resolveRules([baseRule({ nodeId: '' })], [])).toEqual([]);
  });

  test('falls back to the base style and leaves match undefined when the field is missing', () => {
    const r = resolveRules([baseRule({ fieldName: 'missing' })], [])[0]!;
    expect(r.style).toEqual({ fillColor: 'green' });
    expect(r.match).toBeUndefined();
  });

  test('styles by the last non-null value and exposes the match so the UI can format a tooltip', () => {
    const frame = makeFrame('temp', [10, 60, null]);
    const r = resolveRules([baseRule({ fieldName: 'temp', name: 'Sensor A', link: 'https://x' })], [frame])[0]!;
    expect(r.style).toBe(YELLOW);
    expect(r.match?.field.name).toBe('temp');
    expect(r.match?.displayName).toBe('temp');
    expect(r.match?.value).toBe(60);
    expect(r.name).toBe('Sensor A');
    expect(r.link).toBe('https://x');
  });

  test('reports value=null when all field values are null', () => {
    const frame = makeFrame('temp', [null]);
    const r = resolveRules([baseRule({ fieldName: 'temp' })], [frame])[0]!;
    expect(r.match?.value).toBeNull();
  });
});
