import React, { Fragment, useId } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { InlineLabel, MultiCombobox, useStyles2 } from '@grafana/ui';
import type { Column, TagFilter } from '../types';
import { variableOptions } from '../variables';

type Props = {
  columns: Column[];
  filters: TagFilter;
  /** The values of each tag column. */
  tagValues: Record<string, string[]>;
  loading: boolean;
  onChange: (filters: TagFilter | undefined) => void;
};

/** One picker per tag column, ANDed; its values are ORed, and none picked means every value. */
export function Filters({ columns, filters, tagValues, loading, onChange }: Props) {
  const styles = useStyles2(getStyles);
  const id = useId();
  const values = (column: string): string[] => {
    const value = filters[column];
    return value === undefined ? [] : typeof value === 'string' ? [value] : value;
  };

  const write = (column: string, picked: string[]) => {
    const rest = Object.fromEntries(Object.entries(filters).filter(([c]) => c !== column));
    // One value pins an alert instance and becomes a label; a list cannot, so it stays a list.
    const next = picked.length > 0 ? { ...rest, [column]: picked.length === 1 ? picked[0]! : picked } : rest;
    onChange(Object.keys(next).length > 0 ? next : undefined);
  };

  return (
    <div className={styles.grid}>
      {columns
        .filter((c) => c.kind === 'tag')
        .map((c, i) => (
          <Fragment key={c.name}>
            <InlineLabel htmlFor={`${id}-${i}`}>{c.name}</InlineLabel>
            <MultiCombobox
              id={`${id}-${i}`}
              width={20}
              options={[...(tagValues[c.name] ?? []).map((v) => ({ label: v, value: v })), ...variableOptions()]}
              loading={loading}
              value={values(c.name)}
              onChange={(picked) =>
                write(
                  c.name,
                  picked.map((opt) => opt.value)
                )
              }
              placeholder="All"
            />
          </Fragment>
        ))}
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  grid: css({
    display: 'grid',
    gridTemplateColumns: 'max-content max-content',
    rowGap: theme.spacing(1),
  }),
});
