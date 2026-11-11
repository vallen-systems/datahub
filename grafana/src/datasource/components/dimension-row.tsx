import React, { useId, useLayoutEffect, useRef } from 'react';
import { Combobox, IconButton, Input, Stack, Text } from '@grafana/ui';
import { NumberInput } from '../../components/number-input';
import type { Column, Dimension, Grid } from '../types';
import { TIME, dimensionOf, dimensionOptions } from '../spec';

type Props = {
  dimension: Dimension;
  index: number;
  columns: Column[];
  /** Columns other dimensions take: a column may take part in only one. */
  taken: Set<string>;
  canAdd: (kind: Dimension['kind']) => boolean;
  resolved: Grid | null;
  onChange: (dimension: Dimension) => void;
  onRemove: () => void;
};

const TIME_UNITS: Array<[number, string]> = [
  [8.64e10, 'd'],
  [3.6e9, 'h'],
  [6e7, 'min'],
  [1e6, 's'],
  [1e3, 'ms'],
  [1, 'µs'],
];

/** A µs duration in the unit a person would say it in. */
function durationLabel(us: number): string {
  const [size, unit] = TIME_UNITS.find(([size]) => us >= size) ?? TIME_UNITS[TIME_UNITS.length - 1]!;
  return `${us / size} ${unit}`;
}

export function DimensionRow(props: Props) {
  const { columns, taken, canAdd, resolved, onChange, onRemove } = props;
  const dim = props.dimension;
  const id = useId();

  const column = dim.kind === 'time' ? TIME : dim.column;
  // downshift re-calls the handler of the render that made the pick, so the guard reads the
  // column through a ref: a stale `column` would pass the pick on again, forever.
  const current = useRef(column);
  useLayoutEffect(() => {
    current.current = column;
  });
  const addable = (kind: Dimension['kind']) => kind === dim.kind || canAdd(kind);

  const setWidth = (width?: number) => {
    if (dim.kind === 'field') {
      onChange({ kind: 'field', column: dim.column, buckets: width === undefined ? undefined : { width } });
    }
  };

  return (
    <Stack gap={1} alignItems="center" wrap="wrap">
      <span hidden id={id}>
        Dimension {props.index + 1} column
      </span>
      <Combobox
        aria-labelledby={id}
        width={20}
        options={dimensionOptions(columns, taken, addable)}
        value={column || null}
        onChange={(opt) => opt.value !== current.current && onChange(dimensionOf(columns, opt.value))}
        placeholder="Select column"
      />

      {dim.kind === 'field' && (
        <NumberInput
          width={16}
          suffix="/ bucket"
          value={dim.buckets?.width}
          placeholder={resolved ? String(resolved.width) : 'auto'}
          aria-label={`Dimension ${props.index + 1} bucket width`}
          valid={(width) => width > 0}
          onChange={setWidth}
          onClear={() => setWidth()}
        />
      )}

      {dim.kind === 'time' && resolved && (
        <Input
          width={16}
          suffix="/ bucket"
          value={durationLabel(resolved.width)}
          readOnly
          aria-label={`Dimension ${props.index + 1} bucket width`}
        />
      )}

      {resolved && dim.kind !== 'tag' && (
        <Text variant="bodySmall" color="secondary">
          {resolved.count} buckets
        </Text>
      )}

      <IconButton name="trash-alt" aria-label={`Remove dimension ${props.index + 1}`} onClick={onRemove} />
    </Stack>
  );
}
