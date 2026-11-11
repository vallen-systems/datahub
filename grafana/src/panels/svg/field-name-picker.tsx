import React, { useMemo } from 'react';
import { getFieldDisplayName, type DataFrame } from '@grafana/data';
import { Combobox } from '@grafana/ui';

type Props = {
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  data?: DataFrame[];
  placeholder?: string;
};

export function FieldNamePicker({ value, onChange, data, placeholder }: Props) {
  const options = useMemo(() => {
    const frames = data ?? [];
    // Display names tell labelled series apart; `findField` resolves them.
    const names = new Set(frames.flatMap((frame) => frame.fields.map((f) => getFieldDisplayName(f, frame, frames))));
    return [...names].sort((a, b) => a.localeCompare(b)).map((name) => ({ label: name, value: name }));
  }, [data]);

  return (
    <Combobox
      options={options}
      value={value ?? null}
      placeholder={placeholder}
      isClearable
      createCustomValue
      onChange={(opt) => onChange(opt?.value)}
    />
  );
}
