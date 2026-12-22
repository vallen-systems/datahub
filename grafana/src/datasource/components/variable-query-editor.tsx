import React, { useId } from 'react';
import useAsync from 'react-use/lib/useAsync';
import type { QueryEditorProps } from '@grafana/data';
import { Combobox, Field, RadioButtonGroup, Stack } from '@grafana/ui';
import { useTableColumns } from '../../table-columns';
import type { DataSource } from '../datasource';
import type { Column, Config, PanelQuery, VariableQuery } from '../types';
import { resolveName, variableOptions } from '../variables';
import { RequestErrorAlert, loaded } from './query-editor';

type Props = QueryEditorProps<DataSource, PanelQuery, Config, VariableQuery>;

const WIDTH = 30;

const QUERY_TYPES: Array<{ label: string; value: VariableQuery['queryType']; description: string }> = [
  { label: 'Databases', value: 'databases', description: 'All databases' },
  { label: 'Tables', value: 'tables', description: 'The tables of a database' },
  { label: 'Columns', value: 'columns', description: 'The columns of a table' },
  { label: 'Tag values', value: 'tagValues', description: 'The distinct values of a tag column' },
];

const COLUMN_KINDS: Array<{ label: string; value?: Column['kind'] }> = [
  { label: 'All' },
  { label: 'Fields', value: 'field' },
  { label: 'Tags', value: 'tag' },
];

const nameOptions = (names: Array<{ name: string; title?: string }>) => [
  // Combobox reserves description height when the key exists, even if undefined
  ...names.map(({ name, title }) => ({ label: name, value: name, ...(title && { description: title }) })),
  ...variableOptions({ single: true }),
];

export function VariableQueryEditor({ datasource, query, onChange }: Props) {
  const { queryType, database, table } = query;
  const db = resolveName(database);
  const tbl = resolveName(table);
  const databases = useAsync(() => datasource.client.fetchDatabases(), [datasource]);
  const tables = useAsync(() => (db ? datasource.client.fetchTables(db) : Promise.resolve([])), [datasource, db]);
  const columns = useTableColumns(datasource.client, db, tbl);
  const tagColumns = loaded(columns)?.filter((c) => c.kind === 'tag');
  const id = useId();

  return (
    <Stack direction="column" gap={2}>
      <Field noMargin label="Query type">
        <Combobox
          id={`${id}-type`}
          width={WIDTH}
          options={QUERY_TYPES}
          value={queryType}
          onChange={(opt) => onChange({ ...query, queryType: opt.value })}
        />
      </Field>

      {queryType !== 'databases' && (
        <Field noMargin label="Database">
          <Combobox
            id={`${id}-database`}
            width={WIDTH}
            options={nameOptions((loaded(databases) ?? []).map(({ name }) => ({ name })))}
            loading={databases.loading}
            value={database ?? null}
            onChange={(opt) =>
              opt.value !== database && onChange({ ...query, database: opt.value, table: undefined, column: undefined })
            }
            placeholder="Select database"
          />
        </Field>
      )}

      {(queryType === 'columns' || queryType === 'tagValues') && (
        <Field noMargin label="Table">
          <Combobox
            id={`${id}-table`}
            width={WIDTH}
            options={nameOptions(loaded(tables) ?? [])}
            loading={tables.loading}
            value={table ?? null}
            onChange={(opt) => opt.value !== table && onChange({ ...query, table: opt.value, column: undefined })}
            placeholder="Select table"
            disabled={!database}
          />
        </Field>
      )}

      {queryType === 'columns' && (
        <Field noMargin label="Column kind">
          <RadioButtonGroup
            options={COLUMN_KINDS}
            value={query.columnKind}
            onChange={(columnKind) => onChange({ ...query, columnKind })}
          />
        </Field>
      )}

      {queryType === 'tagValues' && (
        <Field noMargin label="Tag column">
          <Combobox
            id={`${id}-column`}
            width={WIDTH}
            options={nameOptions(tagColumns ?? [])}
            loading={columns.loading}
            value={query.column ?? null}
            onChange={(opt) => onChange({ ...query, column: opt.value })}
            placeholder="Select column"
            disabled={!table}
          />
        </Field>
      )}

      <RequestErrorAlert error={databases.error ?? tables.error ?? columns.error} />
    </Stack>
  );
}
