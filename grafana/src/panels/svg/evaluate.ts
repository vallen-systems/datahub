import { FieldMatcherID, getFieldDisplayName, getFieldMatcher, type DataFrame, type Field } from '@grafana/data';
import type { BaseRule, NodeRule, ThresholdRule } from './types';

export type FieldMatch = {
  field: Field;
  displayName: string;
  /** Last non-null numeric value, or null if no such value exists. */
  value: number | null;
};

export type ResolvedRule = {
  nodeId: string;
  style: BaseRule;
  link: string | undefined;
  name: string | undefined;
  match: FieldMatch | undefined;
};

export function pickLastNonNull(values: readonly unknown[] | undefined): number | null {
  if (!values) {
    return null;
  }
  for (let i = values.length - 1; i >= 0; i--) {
    const v = values[i];
    if (v !== null && v !== undefined && typeof v === 'number' && !Number.isNaN(v)) {
      return v;
    }
  }
  return null;
}

/** Grafana's byName matcher: first field whose raw or display name equals `name`. */
export function findField(series: DataFrame[], name: string): { field: Field; frame: DataFrame } | undefined {
  const matches = getFieldMatcher({ id: FieldMatcherID.byName, options: name });
  for (const frame of series) {
    const field = frame.fields.find((f) => matches(f, frame, series));
    if (field) {
      return { field, frame };
    }
  }
  return undefined;
}

/**
 * Grafana-style threshold evaluation. Returns the highest threshold whose value
 * is <= the input, or the base rule if no threshold matches or the input is null.
 */
export function evaluateThresholds(
  value: number | null,
  base: BaseRule,
  thresholds: readonly ThresholdRule[]
): BaseRule {
  if (value === null) {
    return base;
  }
  let match: BaseRule = base;
  for (const r of [...thresholds].sort((a, b) => a.value - b.value)) {
    if (value >= r.value) {
      match = r;
    } else {
      break;
    }
  }
  return match;
}

/**
 * Resolves each rule against the current data: which style to apply, the link
 * to navigate to, and the field match (if any). Pure — no DOM, no presentation —
 * so the panel only has to translate this list into mutations and the tooltip
 * formatter only has to render strings.
 *
 * Rules with no nodeId are dropped; rules whose field is missing get
 * `match: undefined` and fall back to the base style.
 */
export function resolveRules(rules: readonly NodeRule[], series: DataFrame[]): ResolvedRule[] {
  const out: ResolvedRule[] = [];
  for (const rule of rules) {
    if (!rule.nodeId) {
      continue;
    }
    const found = rule.fieldName ? findField(series, rule.fieldName) : undefined;
    const value = found ? pickLastNonNull(found.field.values) : null;
    const style = evaluateThresholds(value, rule.base, rule.thresholds);
    out.push({
      nodeId: rule.nodeId,
      style,
      link: rule.link,
      name: rule.name,
      match: found
        ? { field: found.field, displayName: getFieldDisplayName(found.field, found.frame, series), value }
        : undefined,
    });
  }
  return out;
}
