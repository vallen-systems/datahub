import React, { useId } from 'react';
import { Combobox, IconButton, Stack } from '@grafana/ui';
import { AGGREGATE_FNS, type Aggregation, type Column } from '../types';
import { aggregationOf, fieldOptions, functionsOf, isVariable } from '../spec';
import { variableOptions } from '../variables';

type Props = {
  aggregation: Aggregation;
  index: number;
  columns: Column[];
  onChange: (aggregation: Aggregation) => void;
  onRemove: () => void;
};

export function AggregationRow({ aggregation, index, columns, onChange, onRemove }: Props) {
  const variable = isVariable(aggregation.column);
  const selected = columns.find((c) => c.kind === 'field' && c.name === aggregation.column);
  // The server checks a variable. A pick the table no longer lists offers nothing, rather than functions that cannot commit.
  const fns = variable ? AGGREGATE_FNS : functionsOf(selected);
  const options = [...fieldOptions(columns), ...variableOptions()];
  const id = useId();

  return (
    <Stack gap={1} alignItems="center">
      <span hidden id={`${id}-column`}>
        Aggregation {index + 1} column
      </span>
      <span hidden id={`${id}-fn`}>
        Aggregation {index + 1} function
      </span>
      <Combobox
        aria-labelledby={`${id}-column`}
        width={20}
        options={options}
        value={variable || selected ? aggregation.column : null}
        onChange={(opt) =>
          opt.value !== aggregation.column && onChange(aggregationOf(columns, opt.value, aggregation.fn))
        }
        placeholder="Select column"
        disabled={options.length === 0}
      />
      <Combobox
        aria-labelledby={`${id}-fn`}
        width={12}
        options={fns.map((fn) => ({ label: fn, value: fn }))}
        value={aggregation.fn}
        onChange={(opt) => opt.value !== aggregation.fn && onChange({ ...aggregation, fn: opt.value })}
        disabled={fns.length < 2}
      />
      <IconButton name="trash-alt" aria-label={`Remove aggregation ${index + 1}`} onClick={onRemove} />
    </Stack>
  );
}
