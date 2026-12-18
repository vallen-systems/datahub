import React, { useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  ClipboardButton,
  type ComboboxOption,
  DatePickerWithInput,
  Drawer,
  Field,
  FieldSet,
  IconButton,
  Input,
  Modal,
  MultiCombobox,
  Stack,
} from '@grafana/ui';
import type { CreatedToken, DatahubClient } from '../client';
import { DATABASE_PERMISSIONS, errorMessage, nameError as validateName, PERMISSIONS, type Permission } from './api';

type Props = {
  client: DatahubClient;
  databases: string[];
  initialDatabase?: string;
  existing: string[];
  onClose: () => void;
  onDone: () => void;
};

const EXPIRY_PRESETS = [
  { label: '+30 days', days: 30 },
  { label: '+90 days', days: 90 },
  { label: '+1 year', days: 365 },
];

/** Database choice for all databases, including future ones. Excludes the others. */
const ALL_DATABASES = '*';

function SecretModal({ token, onClose }: { token: CreatedToken; onClose: () => void }) {
  return (
    <Modal
      isOpen
      title={`Token ${token.name} created`}
      onDismiss={onClose}
      closeOnEscape={false}
      closeOnBackdropClick={false}
    >
      <Field label="Secret">
        <Input id="token-secret" readOnly value={token.secret} onFocus={(e) => e.currentTarget.select()} />
      </Field>
      <Alert severity="warning" title="This secret is shown only once.">
        A lost secret can&apos;t be recovered: delete the token and create a new one.
      </Alert>
      <Modal.ButtonRow>
        <ClipboardButton variant="primary" getText={() => token.secret} onClipboardCopy={onClose}>
          Copy to clipboard and close
        </ClipboardButton>
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      </Modal.ButtonRow>
    </Modal>
  );
}

export function CreateTokenDrawer({ client, databases, initialDatabase, existing, onClose, onDone }: Props) {
  const [created, setCreated] = useState<CreatedToken>();
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<string[]>(initialDatabase ? [initialDatabase] : []);
  const [permissions, setPermissions] = useState<Permission[]>([initialDatabase ? 'database:write' : 'database:read']);
  const [admin, setAdmin] = useState(false);
  const [expiryDate, setExpiryDate] = useState<Date>();
  const [tomorrow] = useState(() => new Date(Date.now() + 86_400_000));
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const nameError = validateName(name, existing, 'Token');
  const ready = name && !nameError && (admin || (selected.length > 0 && permissions.length > 0));

  const select = (options: Array<ComboboxOption<string>>) => {
    const values = options.map((o) => o.value);
    const pickedAll = values.includes(ALL_DATABASES) && !selected.includes(ALL_DATABASES);
    setSelected(pickedAll ? [ALL_DATABASES] : values.filter((v) => v !== ALL_DATABASES));
  };

  const toggle = (p: Permission) =>
    setPermissions((current) => (current.includes(p) ? current.filter((x) => x !== p) : [...current, p]));
  const checkbox = (p: Permission) => (
    <Checkbox
      key={p}
      label={p}
      description={PERMISSIONS[p].description}
      value={permissions.includes(p)}
      onChange={() => toggle(p)}
    />
  );

  const create = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setCreated(
        await client.createToken({
          name,
          ...(admin
            ? { permissions: ['admin'], databases: '*' }
            : { permissions, databases: selected.includes(ALL_DATABASES) ? '*' : selected }),
          expiresAt: expiryDate?.toISOString(),
        })
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return <SecretModal token={created} onClose={onDone} />;
  }
  return (
    <Drawer title="New token" closeOnMaskClick={false} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Field
          label="Name"
          description="Who uses this token, e.g. a device, script or service"
          invalid={Boolean(nameError)}
          error={nameError}
        >
          <Input value={name} id="token-name" autoFocus onChange={(e) => setName(e.currentTarget.value)} />
        </Field>
        <Field>
          <Checkbox
            label="admin"
            description={PERMISSIONS.admin.description}
            value={admin}
            onChange={() => setAdmin(!admin)}
          />
        </Field>
        {!admin && (
          <>
            <Field label="Databases" htmlFor="token-databases">
              <MultiCombobox
                value={selected}
                options={[
                  { value: ALL_DATABASES, label: 'All databases', description: 'Including future ones' },
                  ...databases.map((db) => ({ value: db })),
                ]}
                onChange={select}
                id="token-databases"
              />
            </Field>
            <FieldSet label="Permissions">
              <Stack direction="column" gap={1} alignItems="flex-start">
                {DATABASE_PERMISSIONS.map(checkbox)}
              </Stack>
            </FieldSet>
          </>
        )}
        <Field label="Expires">
          <Stack direction="column" gap={0.5}>
            <DatePickerWithInput
              closeOnSelect
              placeholder="Never"
              minDate={tomorrow}
              value={expiryDate ?? ''}
              onChange={(d) => setExpiryDate(typeof d === 'string' ? undefined : d)}
              suffix={
                expiryDate && (
                  <IconButton name="times" aria-label="Never expire" onClick={() => setExpiryDate(undefined)} />
                )
              }
            />
            <Stack gap={0}>
              {EXPIRY_PRESETS.map(({ label, days }) => (
                <Button
                  key={label}
                  size="sm"
                  variant="secondary"
                  fill="text"
                  onClick={() => setExpiryDate(new Date(Date.now() + days * 86_400_000))}
                >
                  {label}
                </Button>
              ))}
            </Stack>
          </Stack>
        </Field>
        {error && <Alert title="Couldn't create the token">{error}</Alert>}
        <Stack gap={1}>
          <Button type="submit" disabled={!ready || busy} icon={busy ? 'spinner' : undefined}>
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
