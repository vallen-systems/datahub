import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryEditor } from './query-editor';
import { DimensionRow } from './dimension-row';
import type { Table } from '../../client';
import type { DataSource } from '../datasource';
import { stubVariables } from '../variables.stub';
import type { Dimension, Grid, PanelQuery } from '../types';

/** A data source whose database holds these tables. */
function makeDataSource(tables: Table[] = []): DataSource {
  return {
    client: {
      fetchDatabases: jest.fn().mockResolvedValue([]),
      fetchTables: jest.fn().mockResolvedValue(tables.map(({ columns: _columns, ...summary }) => summary)),
      fetchTable: jest.fn().mockImplementation(async (_db: string, name: string) => {
        const table = tables.find((t) => t.name === name);
        if (!table) {
          throw new Error(`Unknown table: ${name}`);
        }
        return table;
      }),
      fetchTagValues: jest.fn().mockResolvedValue([]),
    },
  } as unknown as DataSource;
}

const QUERY: PanelQuery = {
  refId: 'A',
  spec: {
    version: 1,
    database: 'plant-1',
    table: 'engine',
    dimensions: [{ kind: 'time' }],
    aggregations: [{ column: 'TEMP', fn: 'avg' }],
  },
};

const VARIABLES = { table: 'engine', tag: 'sensor' };

function choose(picker: HTMLElement, value: string) {
  fireEvent.change(picker, { target: { value } });
  fireEvent.keyDown(picker, { key: 'ArrowDown' });
  fireEvent.keyDown(picker, { key: 'Enter' });
}

describe('QueryEditor', () => {
  test('does not run the query on mount — a run is a side-effect of a user handler', async () => {
    const onRunQuery = jest.fn();
    await act(async () => {
      render(<QueryEditor datasource={makeDataSource()} query={QUERY} onChange={jest.fn()} onRunQuery={onRunQuery} />);
    });
    expect(onRunQuery).not.toHaveBeenCalled();
  });

  test('renders a query without a spec, as a new dashboard panel has', async () => {
    const bare = { refId: 'A' } as PanelQuery;
    await act(async () => {
      render(<QueryEditor datasource={makeDataSource()} query={bare} onChange={jest.fn()} onRunQuery={jest.fn()} />);
    });
    expect(screen.getByRole('button', { name: /Presets/ })).toBeInTheDocument();
  });

  test("reads a saved query's columns from its table", async () => {
    const datasource = makeDataSource([
      { name: 'engine', title: 'Engine', columns: [{ name: 'TEMP', kind: 'field', type: 'float64' }] },
    ]);
    const { getByRole } = render(
      <QueryEditor datasource={datasource} query={QUERY} onChange={jest.fn()} onRunQuery={jest.fn()} />
    );
    await waitFor(() => expect(getByRole('button', { name: /Presets/ })).toBeEnabled());
  });

  test('fetches no columns for a multi-value table variable', async () => {
    stubVariables({ tables: ['engine', 'pump'] });
    const datasource = makeDataSource();
    const query = { ...QUERY, spec: { ...QUERY.spec, table: '$tables' } };
    await act(async () => {
      render(<QueryEditor datasource={datasource} query={query} onChange={jest.fn()} onRunQuery={jest.fn()} />);
    });
    expect(datasource.client.fetchTable).not.toHaveBeenCalled();
  });

  describe('filters', () => {
    const renderFiltered = async (filters?: { sensor: string }) => {
      const datasource = makeDataSource([
        {
          name: 'engine',
          title: 'Engine',
          columns: [
            { name: 'line', kind: 'tag', type: 'string' },
            { name: 'sensor', kind: 'tag', type: 'string' },
          ],
        },
      ]);
      const values: Record<string, string[]> = { line: ['a'], sensor: ['s1', 's2'] };
      (datasource.client.fetchTagValues as jest.Mock).mockImplementation(async (db, table, tag) =>
        db === 'plant-1' && table === 'engine' ? values[tag] : []
      );
      const onChange = jest.fn();
      const query = { ...QUERY, spec: { ...QUERY.spec, filters: filters && { tags: filters } } };
      await act(async () => {
        render(<QueryEditor datasource={datasource} query={query} onChange={onChange} onRunQuery={jest.fn()} />);
      });
      return onChange;
    };

    test("adds a filter once a value from the table's tags is picked", async () => {
      const onChange = await renderFiltered();
      choose(screen.getByRole('combobox', { name: 'sensor' }), 's2');
      await waitFor(() => expect(onChange).toHaveBeenCalled());
      expect(onChange.mock.calls[0][0].spec.filters).toEqual({ tags: { sensor: 's2' } });
    });

    test('removes the filter when its last value is cleared', async () => {
      const onChange = await renderFiltered({ sensor: 's1' });
      fireEvent.click(screen.getByRole('button', { name: 'Remove s1' }));
      await waitFor(() => expect(onChange).toHaveBeenCalled());
      expect(onChange.mock.calls[0][0].spec.filters).toBeUndefined();
    });
  });

  test.each(['RPM', '$fields', '$tag'])('appends avg of %s picked in the trailing combobox', async (picked) => {
    stubVariables({ fields: ['RPM', 'TEMP'], tag: 'sensor' });
    const datasource = makeDataSource([
      {
        name: 'engine',
        title: 'Engine',
        columns: [
          { name: 'TEMP', kind: 'field', type: 'float64' },
          { name: 'RPM', kind: 'field', type: 'float64' },
          { name: 'sensor', kind: 'tag', type: 'string' },
        ],
      },
    ]);
    const onChange = jest.fn();
    await act(async () => {
      render(<QueryEditor datasource={datasource} query={QUERY} onChange={onChange} onRunQuery={jest.fn()} />);
    });
    choose(screen.getByPlaceholderText('+ Aggregation'), picked);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange.mock.calls[0][0].spec.aggregations).toEqual([
      { column: 'TEMP', fn: 'avg' },
      { column: picked, fn: 'avg' },
    ]);
  });

  test('shows a variable aggregation and lets its function change, whatever it resolves to', async () => {
    stubVariables(VARIABLES);
    const query = { ...QUERY, spec: { ...QUERY.spec, aggregations: [{ column: '$tag', fn: 'max' as const }] } };
    const onChange = jest.fn();
    await act(async () => {
      render(<QueryEditor datasource={makeDataSource()} query={query} onChange={onChange} onRunQuery={jest.fn()} />);
    });
    const column = screen.getByRole('combobox', { name: 'Aggregation 1 column' });
    expect(column).toHaveValue('$tag');
    expect(column).toBeEnabled();
    choose(screen.getByRole('combobox', { name: 'Aggregation 1 function' }), 'min');
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange.mock.calls[0][0].spec.aggregations).toEqual([{ column: '$tag', fn: 'min' }]);
  });

  describe('picking a table', () => {
    const SENSOR = { name: 'sensor', kind: 'tag', type: 'string' } as const;
    const pickTable = async (query: PanelQuery, table: string) => {
      const datasource = makeDataSource([
        { name: 'engine', title: 'Engine', columns: [SENSOR, { name: 'TEMP', kind: 'field', type: 'float64' }] },
        { name: 'pump', title: 'Pump', columns: [SENSOR, { name: 'RPM', kind: 'field', type: 'float64' }] },
      ]);
      const onChange = jest.fn();
      await act(async () => {
        render(<QueryEditor datasource={datasource} query={query} onChange={onChange} onRunQuery={jest.fn()} />);
      });
      choose(screen.getByRole('combobox', { name: 'Table' }), table);
      await waitFor(() => expect(onChange).toHaveBeenCalled());
      return onChange.mock.calls[0][0].spec;
    };

    test('seeds a new query with a time dimension and avg of the first field', async () => {
      const fresh: PanelQuery = {
        refId: 'A',
        spec: { version: 1, database: 'plant-1', dimensions: [], aggregations: [] },
      };
      expect(await pickTable(fresh, 'engine')).toEqual({
        version: 1,
        database: 'plant-1',
        table: 'engine',
        dimensions: [{ kind: 'time' }],
        aggregations: [{ column: 'TEMP', fn: 'avg' }],
      });
    });

    test('leaves the aggregations a switch dropped empty, not reseeded', async () => {
      expect(await pickTable(QUERY, 'pump')).toMatchObject({
        table: 'pump',
        dimensions: [{ kind: 'time' }],
        aggregations: [],
      });
    });

    test('keeps the spec when picking a variable that resolves to the same table', async () => {
      stubVariables(VARIABLES);
      expect(await pickTable(QUERY, '$table')).toEqual({ ...QUERY.spec, table: '$table' });
    });

    test('keeps a variable column the new table also resolves', async () => {
      stubVariables(VARIABLES);
      const grouped: PanelQuery = {
        refId: 'A',
        spec: { ...QUERY.spec, dimensions: [{ kind: 'tag', column: '$tag' }] },
      };
      expect((await pickTable(grouped, 'pump')).dimensions).toEqual([{ kind: 'tag', column: '$tag' }]);
    });

    /** An editor whose `pump` columns load only when `loadPump` is called. */
    const renderSlowPump = async (query: PanelQuery) => {
      const pumpTable: Table = { name: 'pump', columns: [{ name: 'RPM', kind: 'field', type: 'float64' }] };
      const datasource = makeDataSource([{ name: 'engine', columns: [SENSOR] }, pumpTable]);
      let loadPump!: () => void;
      const pump = new Promise<Table>((done) => (loadPump = () => done(pumpTable)));
      const fetchTable = datasource.client.fetchTable as jest.Mock;
      const others = fetchTable.getMockImplementation()!;
      fetchTable.mockImplementation((db: string, name: string) => (name === 'pump' ? pump : others(db, name)));
      const onChange = jest.fn();
      const editor = (q: PanelQuery) => (
        <QueryEditor datasource={datasource} query={q} onChange={onChange} onRunQuery={jest.fn()} />
      );
      const { rerender } = await act(async () => render(editor(query)));
      choose(screen.getByRole('combobox', { name: 'Table' }), 'pump');
      await waitFor(() => expect(fetchTable).toHaveBeenCalledWith('plant-1', 'pump'));
      return { onChange, loadPump, rerender: (q: PanelQuery) => rerender(editor(q)) };
    };

    test('keeps an edit made while the columns loaded', async () => {
      const { onChange, loadPump, rerender } = await renderSlowPump(QUERY);
      const edited = { ...QUERY, spec: { ...QUERY.spec, aggregations: [{ column: 'RPM', fn: 'max' as const }] } };
      rerender(edited);
      await act(async () => loadPump());
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.calls[0][0].spec).toEqual({ ...edited.spec, table: 'pump' });
    });

    test('applies the latest of two quick picks', async () => {
      const { onChange, loadPump } = await renderSlowPump(QUERY);
      choose(screen.getByRole('combobox', { name: 'Table' }), 'engine');
      await waitFor(() => expect(onChange).toHaveBeenCalled());
      await act(async () => loadPump());
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.calls[0][0].spec.table).toBe('engine');
    });

    test('keeps the dimensions a seeded query carries over', async () => {
      const grouped: PanelQuery = {
        refId: 'A',
        spec: { ...QUERY.spec, dimensions: [{ kind: 'tag', column: 'sensor' }], aggregations: [] },
      };
      expect(await pickTable(grouped, 'pump')).toMatchObject({
        dimensions: [{ kind: 'tag', column: 'sensor' }],
        aggregations: [{ column: 'RPM', fn: 'avg' }],
      });
    });
  });

  test('adds a variable dimension with the kind of the column it resolves to', async () => {
    stubVariables(VARIABLES);
    const datasource = makeDataSource([
      { name: 'engine', title: 'Engine', columns: [{ name: 'sensor', kind: 'tag', type: 'string' }] },
    ]);
    const onChange = jest.fn();
    await act(async () => {
      render(<QueryEditor datasource={datasource} query={QUERY} onChange={onChange} onRunQuery={jest.fn()} />);
    });
    choose(screen.getByPlaceholderText('+ Dimension'), '$tag');
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange.mock.calls[0][0].spec.dimensions).toEqual([{ kind: 'time' }, { kind: 'tag', column: '$tag' }]);
  });

  test("shows the server's problem detail when the table fails to load", async () => {
    const datasource = makeDataSource();
    (datasource.client.fetchTable as jest.Mock).mockRejectedValue({
      status: 404,
      statusText: 'Not Found',
      data: { detail: 'Unknown table: engine' },
    });
    const { findByText } = render(
      <QueryEditor datasource={datasource} query={QUERY} onChange={jest.fn()} onRunQuery={jest.fn()} />
    );
    expect(await findByText('Unknown table: engine')).toBeInTheDocument();
  });
});

describe('DimensionRow', () => {
  const field: Dimension = { kind: 'field', column: 'rpm', buckets: { width: 10 } };

  const renderRow = (onChange: jest.Mock, dimension: Dimension = field, resolved: Grid | null = null) =>
    render(
      <DimensionRow
        dimension={dimension}
        index={0}
        columns={[
          { name: 'rpm', kind: 'field', type: 'float64' },
          { name: 'load', kind: 'field', type: 'float64' },
        ]}
        taken={new Set()}
        canAdd={() => true}
        resolved={resolved}
        onChange={onChange}
        onRemove={jest.fn()}
      />
    );

  const typeWidth = (getByLabelText: (label: string) => HTMLElement, value: string) => {
    fireEvent.change(getByLabelText('Dimension 1 bucket width'), { target: { value } });
    fireEvent.blur(getByLabelText('Dimension 1 bucket width'));
  };

  test('writes a typed width into the dimension', () => {
    const onChange = jest.fn();
    const { getByLabelText } = renderRow(onChange, { kind: 'field', column: 'rpm' });
    typeWidth(getByLabelText, '0.5');
    expect(onChange).toHaveBeenCalledWith({ kind: 'field', column: 'rpm', buckets: { width: 0.5 } });
  });

  test('drops the buckets when the width is cleared', () => {
    const onChange = jest.fn();
    const { getByLabelText } = renderRow(onChange);
    typeWidth(getByLabelText, '');
    expect(onChange.mock.calls[0][0]).toStrictEqual({ kind: 'field', column: 'rpm', buckets: undefined });
  });

  test('drops the buckets when the column changes', async () => {
    const onChange = jest.fn();
    choose(renderRow(onChange).getByRole('combobox', { name: 'Dimension 1 column' }), 'load');
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange.mock.calls[0][0]).toStrictEqual({ kind: 'field', column: 'load' });
  });

  test('shows an unset width as auto, or as the resolved one', () => {
    const unset: Dimension = { kind: 'field', column: 'rpm' };
    const placeholder = (r: ReturnType<typeof renderRow>) =>
      r.getByLabelText('Dimension 1 bucket width').getAttribute('placeholder');
    const before = renderRow(jest.fn(), unset);
    expect(placeholder(before)).toBe('auto');
    before.unmount();

    const after = renderRow(jest.fn(), unset, { start: 0, end: 4, width: 1, count: 4 });
    expect(placeholder(after)).toBe('1');
    expect(after.getByText('4 buckets')).toBeTruthy();
  });

  test('reads the resolved grid back, a time width in the unit one would say it in', () => {
    const grid = { start: 0, end: 124_000_000, width: 1_000_000, count: 124 };
    const { getByLabelText, getByText } = renderRow(jest.fn(), { kind: 'time' }, grid);
    expect(getByLabelText('Dimension 1 bucket width')).toHaveValue('1 s');
    expect(getByText('124 buckets')).toBeTruthy();
  });
});
