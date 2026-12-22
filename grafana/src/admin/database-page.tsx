import React, { type ComponentProps, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAsyncRetry } from 'react-use';
import {
  Alert,
  Button,
  EmptyState,
  FilterInput,
  IconButton,
  InteractiveTable,
  LinkButton,
  LoadingPlaceholder,
  Stack,
  Text,
  TextLink,
} from '@grafana/ui';
import { AdminPage, type Admin } from './admin-page';
import { DeleteDatabaseModal, DeleteTableModal } from './delete-modal';
import type { Table } from '../client';
import { useTableColumns } from '../table-columns';
import { errorMessage, errorStatus, notifySuccess } from './api';
import { DATABASES_URL, newTokenUrl } from './urls';

const count = (table: Table, kind: 'field' | 'tag') => table.columns.filter((c) => c.kind === kind).length;

const COLUMN_COLUMNS: ComponentProps<typeof InteractiveTable<Table['columns'][number]>>['columns'] = [
  { id: 'name', header: 'Column' },
  { id: 'kind', header: 'Kind' },
  { id: 'type', header: 'Type' },
  { id: 'unit', header: 'Unit' },
  { id: 'preAggregateFn', header: 'Pre-aggregation' },
  { id: 'description', header: 'Description' },
];

const tableColumns = (onDelete: (t: Table) => void): ComponentProps<typeof InteractiveTable<Table>>['columns'] => [
  { id: 'name', header: 'Name', sortType: 'string' },
  {
    id: 'title',
    header: 'Title',
    sortType: (a, b) => (a.original.title ?? '').localeCompare(b.original.title ?? ''),
  },
  { id: 'tags', header: 'Tags', cell: ({ row }) => count(row.original, 'tag') },
  { id: 'fields', header: 'Fields', cell: ({ row }) => count(row.original, 'field') },
  {
    id: 'actions',
    disableGrow: true,
    cell: ({ row: { original: t } }) => (
      <IconButton name="trash-alt" variant="destructive" tooltip={`Delete ${t.name}`} onClick={() => onDelete(t)} />
    ),
  },
];

function Columns({ client, database, table }: Pick<Admin, 'client'> & { database: string; table: Table }) {
  const columns = useTableColumns(client, database, table.name);
  return (
    <Stack direction="column" gap={1}>
      {table.description && <Text color="secondary">{table.description}</Text>}
      {columns.error ? (
        <Alert title="Failed to load columns">{errorMessage(columns.error)}</Alert>
      ) : columns.loading ? (
        <LoadingPlaceholder text="Loading columns…" />
      ) : (
        <InteractiveTable data={columns.value ?? []} getRowId={(c) => c.name} columns={COLUMN_COLUMNS} />
      )}
    </Stack>
  );
}

function Tables({ client, database, onFound }: Admin & { database: string; onFound: (found: boolean) => void }) {
  const tables = useAsyncRetry(() => client.fetchTables(database), [client, database]);
  const notFound = errorStatus(tables.error) === 404;
  useEffect(() => onFound(!notFound), [notFound, onFound]);
  const [search, setSearch] = useState('');
  const [deleting, setDeleting] = useState<Table>();
  const columns = useMemo(() => tableColumns(setDeleting), []);

  if (notFound) {
    return (
      <EmptyState variant="not-found" message={`Database ${database} not found`}>
        <TextLink href={DATABASES_URL} inline={false}>
          Back to databases
        </TextLink>
      </EmptyState>
    );
  }
  if (tables.error) {
    return <Alert title="Failed to load tables">{errorMessage(tables.error)}</Alert>;
  }
  if (tables.loading && !tables.value) {
    return <LoadingPlaceholder text="Loading tables…" />;
  }
  const all = tables.value ?? [];
  const shown = all.filter((t) => [t.name, t.title ?? ''].some((s) => s.toLowerCase().includes(search.toLowerCase())));
  return (
    <Stack direction="column" gap={2}>
      <FilterInput placeholder="Filter tables" value={search} onChange={setSearch} width={30} />
      {all.length === 0 ? (
        <EmptyState variant="not-found" message="No tables yet">
          Tables appear once a client uploads its setup.
        </EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState variant="not-found" message="No tables found" />
      ) : (
        <InteractiveTable
          data={shown}
          getRowId={(t) => t.name}
          pageSize={50}
          renderExpandedRow={(t) => <Columns client={client} database={database} table={t} />}
          columns={columns}
        />
      )}
      {deleting && (
        <DeleteTableModal
          name={deleting.name}
          onDelete={async () => {
            await client.deleteTable(database, deleting.name);
            notifySuccess(`Table ${deleting.name} deleted`);
            setDeleting(undefined);
            tables.retry();
          }}
          onDismiss={() => setDeleting(undefined)}
        />
      )}
    </Stack>
  );
}

export default function DatabasePage() {
  const database = useParams<'name'>().name!;
  const navigate = useNavigate();
  const [found, setFound] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const actions = found && (
    <>
      <LinkButton variant="secondary" icon="plus" href={newTokenUrl(database)}>
        Token
      </LinkButton>
      <Button variant="destructive" icon="trash-alt" onClick={() => setDeleting(true)}>
        Delete
      </Button>
    </>
  );
  return (
    <AdminPage actions={actions} pageNav={{ text: database }}>
      {(admin) => (
        <>
          <Tables {...admin} database={database} onFound={setFound} />
          {deleting && (
            <DeleteDatabaseModal
              name={database}
              onDelete={async () => {
                await admin.client.deleteDatabase(database);
                notifySuccess(`Database ${database} deleted`);
                void navigate(DATABASES_URL);
              }}
              onDismiss={() => setDeleting(false)}
            />
          )}
        </>
      )}
    </AdminPage>
  );
}
