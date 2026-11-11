import React from 'react';
import { RadioButtonGroup } from '@grafana/ui';
import { formatsFor, inferFormat } from '../format';
import type { Format, QuerySpec } from '../types';

const AUTO = '__auto__';

const LABELS: Record<Format, string> = {
  table: 'Table',
  timeseries: 'Time series',
  histogram: 'Histogram',
  heatmap: 'Heatmap',
};
const FORMATS = Object.keys(LABELS) as Format[];

type Props = {
  spec: QuerySpec;
  format?: Format;
  onChange: (format?: Format) => void;
};

/**
 * Only an explicit choice is stored, so a spec edited later re-infers rather than going stale.
 * Formats the spec cannot render stay visible but disabled, so the group keeps its shape. A pin
 * the spec cannot render reads as Auto but stays stored, and returns once the shape fits again.
 */
export function FormatSelect({ spec, format, onChange }: Props) {
  const allowed = formatsFor(spec);
  const options = [
    { label: 'Auto', value: AUTO, description: `Auto: ${LABELS[inferFormat(spec)]}` },
    ...FORMATS.map((f) => ({ label: LABELS[f], value: f })),
  ];

  return (
    <RadioButtonGroup
      size="sm"
      options={options}
      disabledOptions={FORMATS.filter((f) => !allowed.includes(f))}
      value={format && allowed.includes(format) ? format : AUTO}
      onChange={(v) => onChange(v === AUTO ? undefined : (v as Format))}
    />
  );
}
