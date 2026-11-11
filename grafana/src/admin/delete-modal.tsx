import React, { type ReactNode, useState } from 'react';
import { Alert, ConfirmModal } from '@grafana/ui';
import { errorMessage } from './api';

type Props = {
  title: string;
  body: ReactNode;
  confirmationText?: string;
  onDelete: () => Promise<void>;
  onDismiss: () => void;
};

/** A failed delete keeps the modal open with the error. */
export function DeleteModal({ body, onDelete, ...props }: Props) {
  const [error, setError] = useState<string>();
  return (
    <ConfirmModal
      isOpen
      confirmText="Delete"
      {...props}
      body={
        <>
          {body}
          {error && <Alert title="Couldn't delete">{error}</Alert>}
        </>
      }
      onConfirm={() => onDelete().catch((err: unknown) => setError(errorMessage(err)))}
    />
  );
}

export function DeleteDatabaseModal({ name, ...props }: Pick<Props, 'onDelete' | 'onDismiss'> & { name: string }) {
  return (
    <DeleteModal
      title={`Delete database ${name}?`}
      body={<p>This deletes all its tables and data. It can&apos;t be undone.</p>}
      confirmationText={name}
      {...props}
    />
  );
}

export function DeleteTableModal({ name, ...props }: Pick<Props, 'onDelete' | 'onDismiss'> & { name: string }) {
  return (
    <DeleteModal
      title={`Delete table ${name}?`}
      body={<p>This deletes its columns and data. It can&apos;t be undone.</p>}
      confirmationText={name}
      {...props}
    />
  );
}
