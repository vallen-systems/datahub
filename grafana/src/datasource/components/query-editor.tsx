import React, { useId, useLayoutEffect, useRef } from 'react';
import useAsync, { type AsyncState } from 'react-use/lib/useAsync';
import useAsyncFn from 'react-use/lib/useAsyncFn';
import type { PanelData, QueryEditorProps } from '@grafana/data';
import { getTemplateSrv, isFetchError } from '@grafana/runtime';
import { Alert, Box, Button, Combobox, Dropdown, Field, Icon, Menu, Stack, Text, Tooltip } from '@grafana/ui';
import { fetchTableColumns, useTableColumns } from '../../table-columns';
import type { DataSource } from '../datasource';
import { alertNotice } from '../format';
import {
  TIME,
  aggregationOf,
  canAdd,
  dimensionOf,
  dimensionOptions,
  emptySpec,
  fieldOptions,
  presetsFor,
  usedColumns,
  withTable,
  type Preset,
} from '../spec';
import type { Aggregation, Config, Dimension, Grid, PanelQuery } from '../types';
import { variableOptions, withColumnVariables } from '../variables';
import { AddCombobox } from './add-combobox';
import { AggregationRow } from './aggregation-row';
import { DimensionRow } from './dimension-row';
import { Filters } from './filters';
import { FormatSelect } from './format-select';

type Props = QueryEditorProps<DataSource, PanelQuery, Config>;

/** The grids the last run resolved, so the editor can read back what an auto width became. */
function resolvedGrids(data: PanelData | undefined, refId: string): Array<Grid | null> {
  const frame = data?.series.find((f) => f.refId === refId);
  return (frame?.meta?.custom?.grids as Array<Grid | null> | undefined) ?? [];
}

/** `useAsync` keeps the previous value while it reloads; never list or resolve against it. */
export const loaded = <T,>(state: AsyncState<T>) => (state.loading ? undefined : state.value);

function replaceAt<T>(items: T[], i: number, item: T): T[] {
  return items.map((x, j) => (j === i ? item : x));
}

function removeAt<T>(items: T[], i: number): T[] {
  return items.filter((_, j) => j !== i);
}

/** Why a DataHub request failed, if one did. */
export const RequestErrorAlert = ({ error }: { error?: Error }) =>
  error ? (
    <Alert severity="error" title="DataHub request failed">
      {isFetchError<{ detail?: string }>(error) ? (error.data?.detail ?? error.statusText) : error.message}
    </Alert>
  ) : null;

const Card = ({ children }: { children: React.ReactNode }) => (
  <Box backgroundColor="secondary" padding={1} borderRadius="default">
    {children}
  </Box>
);

/** A titled card holding one part of the query. */
const Section = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <Card>
    <Field label={label} noMargin>
      <Stack direction="column" gap={1} alignItems="flex-start">
        {children}
      </Stack>
    </Field>
  </Card>
);

export function QueryEditor({ datasource, query, data, onChange, onRunQuery }: Props) {
  // A new dashboard panel's first query is a bare `{ refId }`: Grafana skips getDefaultQuery there.
  const spec = query.spec ?? emptySpec();
  const { database, table } = spec;
  const templateSrv = getTemplateSrv();
  const scopedVars = data?.request?.scopedVars;
  /** The name a variable stands for; none while a variable stays unresolved, as the server rejects `$`. */
  const resolve = (name?: string) => {
    const resolved = name && templateSrv.replace(name, scopedVars);
    return resolved && !resolved.includes('$') ? resolved : undefined;
  };
  const db = resolve(database);
  const tbl = resolve(table);
  const databases = useAsync(() => datasource.client.fetchDatabases(), [datasource]);
  const tables = useAsync(() => (db ? datasource.client.fetchTables(db) : Promise.resolve([])), [datasource, db]);
  const tableColumns = useTableColumns(datasource.client, db, tbl);
  const columns = loaded(tableColumns) ?? [];
  const tagColumns = columns.filter((c) => c.kind === 'tag').map((c) => c.name);
  const tags = useAsync(
    async () =>
      db && tbl
        ? Object.fromEntries(
            await Promise.all(
              tagColumns.map(async (c) => [c, await datasource.client.fetchTagValues(db, tbl, c)] as const)
            )
          )
        : {},
    // Column names can't hold ','.
    [datasource, db, tbl, tagColumns.join(',')]
  );
  const dimensionColumns = withColumnVariables(columns, scopedVars);
  const dimensions = spec.dimensions ?? [];
  const grids = resolvedGrids(data, query.refId);
  const id = useId();

  const update = (edit: Partial<Pick<PanelQuery, 'spec' | 'view'>>) => {
    onChange({ ...query, ...edit });
    onRunQuery();
  };

  const setDimensions = (next: Dimension[]) => update({ spec: { ...spec, dimensions: next } });
  const setAggregations = (next: Aggregation[]) => update({ spec: { ...spec, aggregations: next } });
  const hasTag = columns.some((c) => c.kind === 'tag');
  const addable = (dims: Dimension[], kind: Dimension['kind']) => canAdd(dims, kind) && (kind !== 'tag' || hasTag);
  const newDimensions = dimensionOptions(dimensionColumns, usedColumns(dimensions), (kind) =>
    addable(dimensions, kind)
  );

  const presets = presetsFor(spec, columns);
  const notAlertable =
    alertNotice(spec) ??
    (templateSrv.containsTemplate(JSON.stringify(spec)) &&
      'Dashboard variables are not resolved in alert rules, recorded queries or public dashboards.');

  const applyPreset = (preset: Preset) =>
    update({ spec: preset.spec, view: preset.format && { format: preset.format } });

  const latest = useRef(query);
  useLayoutEffect(() => {
    latest.current = query;
  });
  const [picking, pickTable] = useAsyncFn(
    async (name: string) => {
      const target = resolve(name);
      const to = db && target ? await fetchTableColumns(datasource.client, db, target) : [];
      // An edit made while the columns loaded wins over the pick.
      if (latest.current !== query) {
        return;
      }
      const next = withTable(spec, name, withColumnVariables(to, scopedVars));
      // Aggregations are required: seed a new query so the pick alone runs.
      // A query the switch emptied stays empty, so the dropped work shows.
      const seed = spec.aggregations.length === 0 && presetsFor(next, to).find((p) => p.label === 'Timeseries')?.spec;
      update({
        spec: seed ? { ...seed, dimensions: next.dimensions?.length ? next.dimensions : seed.dimensions } : next,
      });
    },
    [datasource, db, query, scopedVars, onChange, onRunQuery]
  );
  const error = databases.error ?? tables.error ?? picking.error ?? tableColumns.error ?? tags.error;

  return (
    <>
      <Box display="flex" justifyContent="flex-end" paddingY={0.5}>
        <Dropdown
          overlay={
            <Menu>
              {presets.map((preset) => (
                <Menu.Item key={preset.label} label={preset.label} onClick={() => applyPreset(preset)} />
              ))}
            </Menu>
          }
        >
          <Button variant="secondary" size="sm" icon="layer-group" disabled={presets.length === 0}>
            Presets <Icon name="angle-down" />
          </Button>
        </Dropdown>
      </Box>

      <Stack direction="column" gap={0.5}>
        <Card>
          <Stack gap={1} wrap="wrap">
            <Field noMargin label="Database">
              <Combobox
                id={`${id}-database`}
                width={20}
                options={[
                  ...(loaded(databases) ?? []).map(({ name }) => ({ label: name, value: name })),
                  ...variableOptions({ single: true }),
                ]}
                loading={databases.loading}
                value={database ?? null}
                onChange={(opt) =>
                  opt.value !== database && update({ spec: withTable({ ...spec, database: opt.value }, '', []) })
                }
                placeholder="Select database"
              />
            </Field>

            <Field noMargin label="Table">
              <Combobox
                id={`${id}-table`}
                width={20}
                options={[
                  ...(loaded(tables) ?? []).map((t) => ({
                    label: t.name,
                    value: t.name,
                    // Combobox reserves description height when the key exists, even if undefined
                    ...(t.title && { description: t.title }),
                  })),
                  ...variableOptions({ single: true }),
                ]}
                loading={tables.loading || picking.loading}
                value={table ?? null}
                onChange={(opt) => void pickTable(opt.value)}
                placeholder="Select table"
                disabled={!database}
              />
            </Field>
          </Stack>
        </Card>

        <RequestErrorAlert error={error} />

        {database && table && (
          <>
            {hasTag && (
              <Section label="Filters">
                <Filters
                  columns={columns}
                  filters={spec.filters?.tags ?? {}}
                  tagValues={loaded(tags) ?? {}}
                  loading={tags.loading}
                  onChange={(next) => update({ spec: { ...spec, filters: next && { tags: next } } })}
                />
              </Section>
            )}

            <Section label="Aggregations">
              {spec.aggregations.map((aggregation, i) => (
                <AggregationRow
                  // eslint-disable-next-line react/no-array-index-key -- controlled rows; aggregations have no identity
                  key={i}
                  aggregation={aggregation}
                  index={i}
                  columns={columns}
                  onChange={(next) => setAggregations(replaceAt(spec.aggregations, i, next))}
                  onRemove={() => setAggregations(removeAt(spec.aggregations, i))}
                />
              ))}
              <AddCombobox
                options={[...fieldOptions(columns), ...variableOptions()]}
                placeholder="+ Aggregation"
                onAdd={(name) => setAggregations([...spec.aggregations, aggregationOf(columns, name)])}
              />
            </Section>

            <Section label="Dimensions">
              {dimensions.map((dimension, i) => (
                <DimensionRow
                  key={dimension.kind === 'time' ? TIME : dimension.column}
                  dimension={dimension}
                  index={i}
                  columns={dimensionColumns}
                  taken={usedColumns(removeAt(dimensions, i))}
                  canAdd={(kind) => addable(removeAt(dimensions, i), kind)}
                  resolved={grids[i] ?? null}
                  onChange={(next) => setDimensions(replaceAt(dimensions, i, next))}
                  onRemove={() => setDimensions(removeAt(dimensions, i))}
                />
              ))}
              <AddCombobox
                options={newDimensions}
                placeholder="+ Dimension"
                onAdd={(value) => setDimensions([...dimensions, dimensionOf(dimensionColumns, value)])}
              />
            </Section>

            <Section label="Format">
              <Stack gap={1} alignItems="center">
                <FormatSelect
                  spec={spec}
                  format={query.view?.format}
                  onChange={(format) => update({ view: format && { format } })}
                />
                {notAlertable && (
                  <>
                    <Tooltip content={notAlertable}>
                      <Icon name="info-circle" />
                    </Tooltip>
                    <Text color="secondary">Not alertable</Text>
                  </>
                )}
              </Stack>
            </Section>
          </>
        )}
      </Stack>
    </>
  );
}
