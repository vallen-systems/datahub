import React from 'react';
import { css } from '@emotion/css';
import type { DataFrame, GrafanaTheme2 } from '@grafana/data';
import { Button, ColorPicker, Field, IconButton, Input, Stack, useStyles2 } from '@grafana/ui';
import type { BaseRule, NodeRule, ThresholdRule } from './types';
import { FieldNamePicker } from './field-name-picker';

type Props = {
  rule: NodeRule;
  data?: DataFrame[];
  onChange: (rule: NodeRule) => void;
};

export function NodeRuleBody({ rule, data, onChange }: Props) {
  const updateThresholds = (next: ThresholdRule[]) => {
    onChange({ ...rule, thresholds: next });
  };

  const updateThresholdAt = (index: number, t: ThresholdRule) => {
    const next = rule.thresholds.slice();
    next[index] = t;
    updateThresholds(next);
  };

  const removeThresholdAt = (index: number) => {
    updateThresholds(rule.thresholds.filter((_, i) => i !== index));
  };

  const addThreshold = () => {
    const next = rule.thresholds.length > 0 ? Math.max(...rule.thresholds.map((t) => t.value)) + 10 : 80;
    updateThresholds([...rule.thresholds, { value: next }]);
  };

  const displayed = rule.thresholds
    .map((t, storageIndex) => ({ t, storageIndex }))
    .sort((a, b) => b.t.value - a.t.value);

  return (
    <Stack direction="column" gap={1}>
      <Field label="Name" description="Optional label shown in the hover tooltip">
        <Input
          value={rule.name ?? ''}
          placeholder={rule.nodeId}
          onChange={(e) =>
            onChange({ ...rule, name: e.currentTarget.value === '' ? undefined : e.currentTarget.value })
          }
        />
      </Field>

      <Field label="Metric" description="Field name from a Grafana query">
        <FieldNamePicker
          value={rule.fieldName}
          data={data}
          placeholder="Select or type a field name"
          onChange={(name) => onChange({ ...rule, fieldName: name })}
        />
      </Field>

      <Field
        label="Link"
        description="Optional URL, supports variables — clicking the element navigates in the current tab"
      >
        <Input
          value={rule.link ?? ''}
          placeholder="https://…"
          onChange={(e) =>
            onChange({ ...rule, link: e.currentTarget.value === '' ? undefined : e.currentTarget.value })
          }
        />
      </Field>

      <Field label="Thresholds" description="Highest threshold ≤ value wins; falls through to Base">
        <Stack direction="column" gap={1}>
          <Button icon="plus" variant="secondary" fill="outline" size="sm" onClick={addThreshold}>
            Add threshold
          </Button>
          {displayed.map(({ t, storageIndex }) => (
            <ThresholdRuleRow
              key={storageIndex}
              rule={t}
              onChange={(next) => updateThresholdAt(storageIndex, next)}
              onRemove={() => removeThresholdAt(storageIndex)}
            />
          ))}
          <BaseRuleRow rule={rule.base} onChange={(base) => onChange({ ...rule, base })} />
        </Stack>
      </Field>
    </Stack>
  );
}

type ThresholdProps = {
  rule: ThresholdRule;
  onChange: (rule: ThresholdRule) => void;
  onRemove: () => void;
};

function ThresholdRuleRow({ rule, onChange, onRemove }: ThresholdProps) {
  return (
    <Input
      type="number"
      value={rule.value}
      onChange={(e) => {
        const raw = e.currentTarget.value;
        if (raw === '') {
          return;
        }
        const n = Number(raw);
        if (Number.isFinite(n)) {
          onChange({ ...rule, value: n });
        }
      }}
      prefix={<ColorSwatch color={rule.fillColor} onChange={(c) => onChange({ ...rule, fillColor: c })} />}
      suffix={<IconButton name="trash-alt" tooltip="Remove threshold" onClick={onRemove} />}
    />
  );
}

type BaseProps = {
  rule: BaseRule;
  onChange: (rule: BaseRule) => void;
};

function BaseRuleRow({ rule, onChange }: BaseProps) {
  return (
    <Input
      type="text"
      value="Base"
      disabled
      prefix={<ColorSwatch color={rule.fillColor} onChange={(c) => onChange({ ...rule, fillColor: c })} />}
    />
  );
}

type ColorSwatchProps = {
  color: string | undefined;
  onChange: (color: string | undefined) => void;
};

function ColorSwatch({ color, onChange }: ColorSwatchProps) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.colorPickerPrefix}>
      <ColorPicker color={color ?? 'transparent'} onChange={(c) => onChange(isTransparent(c) ? undefined : c)} />
    </div>
  );
}

function isTransparent(color: string): boolean {
  const normalized = color.replace(/\s+/g, '').toLowerCase();
  return (
    normalized === 'transparent' ||
    /^rgba?\(0,0,0,0(?:\.0+)?\)$/.test(normalized) ||
    /^#[0-9a-f]{6}00$/.test(normalized) || // #rrggbbaa with zero alpha
    /^#[0-9a-f]{3}0$/.test(normalized) // #rgba with zero alpha
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  colorPickerPrefix: css({
    padding: theme.spacing(0, 1),
  }),
});
