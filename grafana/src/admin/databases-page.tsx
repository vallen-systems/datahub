import React, { type ComponentProps, type ReactNode, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAsyncRetry } from 'react-use';
import { dateTimeFormat } from '@grafana/data';
import {
  Alert,
  Button,
  Drawer,
  EmptyState,
  Field,
  FilterInput,
  IconButton,
  Input,
  InteractiveTable,
  LinkButton,
  LoadingPlaceholder,
  Stack,
  TextLink,
} from '@grafana/ui';
import { AdminPage, type Admin } from './admin-page';
import { DeleteDatabaseModal } from './delete-modal';
import type { Database } from '../client';
import { errorMessage, nameError, notifySuccess } from './api';
import { CREATE_PARAM, databaseUrl, newTokenUrl } from './urls';

const databaseColumns = (
  onDelete: (db: Database) => void
): ComponentProps<typeof InteractiveTable<Database>>['columns'] => [
  {
    id: 'name',
    header: 'Name',
    sortType: 'string',
    cell: ({ row: { original: db } }) => (
      <TextLink href={databaseUrl(db.name)} inline={false}>
        {db.name}
      </TextLink>
    ),
  },
  {
    id: 'createdAt',
    header: 'Created',
    cell: ({ row }) => dateTimeFormat(row.original.createdAt),
    sortType: 'string',
  },
  {
    id: 'actions',
    disableGrow: true,
    cell: ({ row: { original: db } }) => (
      <Stack gap={1} alignItems="center">
        <LinkButton size="sm" variant="secondary" icon="plus" href={newTokenUrl(db.name)}>
          Token
        </LinkButton>
        <IconButton name="trash-alt" variant="destructive" tooltip={`Delete ${db.name}`} onClick={() => onDelete(db)} />
      </Stack>
    ),
  },
];

function CreateDatabaseDrawer({
  existing,
  onCreate,
  onClose,
}: {
  existing: string[];
  onCreate: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [serverError, setServerError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const invalid = nameError(name, existing, 'Database');
  const error = invalid ?? serverError;

  const submit = async () => {
    setBusy(true);
    try {
      await onCreate(name);
    } catch (err) {
      setServerError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Drawer title="New database" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="Name" description="A database can't be renamed later." invalid={Boolean(error)} error={error}>
          <Input
            value={name}
            id="database-name"
            autoFocus
            onChange={(e) => {
              setName(e.currentTarget.value);
              setServerError(undefined);
            }}
          />
        </Field>
        <Stack gap={1}>
          <Button type="submit" disabled={!name || Boolean(invalid) || busy} icon={busy ? 'spinner' : undefined}>
            Create
          </Button>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
        </Stack>
      </form>
    </Drawer>
  );
}

function Databases({ client, newButton }: Admin & { newButton: ReactNode }) {
  const rows = useAsyncRetry(() => client.fetchDatabases(), [client]);
  const [filter, setFilter] = useState('');
  const [deleting, setDeleting] = useState<Database>();
  const columns = useMemo(() => databaseColumns(setDeleting), []);
  const [params, setParams] = useSearchParams();
  const creating = params.has(CREATE_PARAM);
  const closeCreate = () => setParams({});

  if (rows.error) {
    return <Alert title="Failed to load databases">{errorMessage(rows.error)}</Alert>;
  }
  if (rows.loading && !rows.value) {
    return <LoadingPlaceholder text="Loading databases…" />;
  }
  const all = rows.value ?? [];
  const shown = all.filter((db) => db.name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <Stack direction="column" gap={2}>
      <FilterInput placeholder="Filter databases" value={filter} onChange={setFilter} width={30} />
      {creating && (
        <CreateDatabaseDrawer
          existing={all.map((db) => db.name)}
          onCreate={async (name) => {
            await client.createDatabase(name);
            notifySuccess(`Database ${name} created`);
            closeCreate();
            rows.retry();
          }}
          onClose={closeCreate}
        />
      )}
      {all.length === 0 ? (
        <EmptyState variant="call-to-action" message="No databases yet" button={newButton} />
      ) : shown.length === 0 ? (
        <EmptyState variant="not-found" message="No databases found" />
      ) : (
        <InteractiveTable data={shown} getRowId={(db) => db.name} pageSize={50} columns={columns} />
      )}
      {deleting && (
        <DeleteDatabaseModal
          name={deleting.name}
          onDelete={async () => {
            await client.deleteDatabase(deleting.name);
            notifySuccess(`Database ${deleting.name} deleted`);
            setDeleting(undefined);
            rows.retry();
          }}
          onDismiss={() => setDeleting(undefined)}
        />
      )}
    </Stack>
  );
}

export default function DatabasesPage() {
  const [, setParams] = useSearchParams();
  const newButton = (
    <Button icon="plus" onClick={() => setParams({ [CREATE_PARAM]: '' })}>
      New database
    </Button>
  );
  return <AdminPage actions={newButton}>{(admin) => <Databases {...admin} newButton={newButton} />}</AdminPage>;
}
