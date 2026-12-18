import React, { type ComponentProps, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAsyncRetry } from 'react-use';
import { dateTimeFormat, dateTimeFormatTimeAgo } from '@grafana/data';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  FilterInput,
  IconButton,
  InteractiveTable,
  LoadingPlaceholder,
  Stack,
  Text,
} from '@grafana/ui';
import { AdminPage, type Admin } from './admin-page';
import type { Token } from '../client';
import { errorMessage, isSystemToken, notifySuccess, PERMISSIONS } from './api';
import { CreateTokenDrawer } from './create-token-drawer';
import { DeleteModal } from './delete-modal';
import { CREATE_PARAM } from './urls';

function matchesSearch(token: Token, search: string) {
  const q = search.trim();
  return token.name.toLowerCase().includes(q.toLowerCase()) || token.prefix.includes(q);
}

const tokenColumns = (
  currentToken: string,
  onDelete: (t: Token) => void
): ComponentProps<typeof InteractiveTable<Token>>['columns'] => [
  { id: 'name', header: 'Name', sortType: 'string' },
  {
    id: 'prefix',
    header: 'Prefix',
    sortType: 'string',
    cell: ({ row }) => (
      <Text color="secondary" variant="code">
        {row.original.prefix ? `${row.original.prefix}…` : '–'}
      </Text>
    ),
  },
  {
    id: 'permissions',
    header: 'Permissions',
    cell: ({ row }) => (
      <Stack gap={0.5} wrap="wrap">
        {row.original.permissions.map((p) => (
          <Badge key={p} text={p} color={PERMISSIONS[p].color} tooltip={PERMISSIONS[p].description} />
        ))}
      </Stack>
    ),
  },
  {
    id: 'databases',
    header: 'Databases',
    cell: ({ row: { original: t } }) =>
      t.databases === '*' ? (
        <Text color="secondary">All databases</Text>
      ) : t.databases.length === 0 ? (
        <Text color="secondary">no databases</Text>
      ) : (
        t.databases.join(', ')
      ),
  },
  {
    id: 'createdAt',
    header: 'Created',
    cell: ({ row }) => dateTimeFormat(row.original.createdAt),
    sortType: 'string',
  },
  {
    id: 'lastUsedAt',
    header: 'Last used',
    // ISO instants in UTC sort as strings; never used sorts oldest.
    sortType: (a, b) => (a.original.lastUsedAt ?? '').localeCompare(b.original.lastUsedAt ?? ''),
    cell: ({ row }) => (row.original.lastUsedAt ? dateTimeFormatTimeAgo(row.original.lastUsedAt) : '–'),
  },
  {
    id: 'expiresAt',
    header: 'Expires',
    // ISO instants in UTC sort as strings; never expiring sorts last.
    sortType: ({ original: { expiresAt: a } }, { original: { expiresAt: b } }) =>
      a && b ? a.localeCompare(b) : Number(!a) - Number(!b),
    cell: ({ row: { original: t } }) =>
      !t.expiresAt ? (
        'Never'
      ) : Date.parse(t.expiresAt) < Date.now() ? (
        <Badge color="red" text="expired" />
      ) : (
        dateTimeFormat(t.expiresAt)
      ),
  },
  {
    id: 'actions',
    disableGrow: true,
    cell: ({ row: { original: t } }) => {
      const locked = isSystemToken(t.name)
        ? 'System tokens cannot be deleted.'
        : t.name === currentToken
          ? "The data source's own token: deleting it would lock this page out."
          : undefined;
      return (
        <IconButton
          name="trash-alt"
          variant="destructive"
          disabled={Boolean(locked)}
          tooltip={locked ?? `Delete ${t.name}`}
          onClick={() => onDelete(t)}
        />
      );
    },
  },
];

function Tokens({ client, current }: Admin) {
  const [params, setParams] = useSearchParams();
  const database = params.get('database') ?? undefined;
  const creating = params.has(CREATE_PARAM);
  const data = useAsyncRetry(async () => {
    const [tokens, databases] = await Promise.all([client.fetchTokens(), client.fetchDatabases()]);
    return { tokens, databases: databases.map((db) => db.name) };
  }, [client]);
  const [search, setSearch] = useState('');
  const [deleting, setDeleting] = useState<Token>();
  const columns = useMemo(() => tokenColumns(current.name, setDeleting), [current.name, setDeleting]);

  if (data.error) {
    return <Alert title="Failed to load tokens">{errorMessage(data.error)}</Alert>;
  }
  if (data.loading && !data.value) {
    return <LoadingPlaceholder text="Loading tokens…" />;
  }
  const tokens = data.value?.tokens ?? [];
  const databases = data.value?.databases ?? [];
  const shown = tokens.filter((t) => matchesSearch(t, search));
  const closeCreate = () => setParams({});

  return (
    <Stack direction="column" gap={2}>
      <FilterInput placeholder="Name or prefix" value={search} onChange={setSearch} width={30} />
      {shown.length === 0 ? (
        <EmptyState variant="not-found" message="No tokens found" />
      ) : (
        <InteractiveTable data={shown} getRowId={(t) => t.name} columns={columns} />
      )}
      {creating && (
        <CreateTokenDrawer
          client={client}
          databases={databases}
          initialDatabase={database && databases.includes(database) ? database : undefined}
          existing={tokens.map((t) => t.name)}
          onClose={closeCreate}
          onDone={() => {
            closeCreate();
            data.retry();
          }}
        />
      )}
      {deleting && (
        <DeleteModal
          title={`Delete token ${deleting.name}?`}
          body={
            <>
              <p>Clients using it stop working immediately.</p>
              <p>Last used: {deleting.lastUsedAt ? dateTimeFormatTimeAgo(deleting.lastUsedAt) : 'never'}</p>
            </>
          }
          onDelete={async () => {
            await client.deleteToken(deleting.name);
            notifySuccess(`Token ${deleting.name} deleted`);
            setDeleting(undefined);
            data.retry();
          }}
          onDismiss={() => setDeleting(undefined)}
        />
      )}
    </Stack>
  );
}

export default function TokensPage() {
  const [, setParams] = useSearchParams();
  const newButton = (
    <Button icon="plus" onClick={() => setParams({ [CREATE_PARAM]: '' })}>
      New token
    </Button>
  );
  return <AdminPage actions={newButton}>{(admin) => <Tokens {...admin} />}</AdminPage>;
}
