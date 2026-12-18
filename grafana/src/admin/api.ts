import { AppEvents } from '@grafana/data';
import { getAppEvents, isFetchError } from '@grafana/runtime';
import type { BadgeColor } from '@grafana/ui';
import type { Permission } from '@server/auth';

export type { Permission };

export const DATASOURCE_TYPE = 'vallen-datahub-datasource';

export const DATABASE_PERMISSIONS = [
  'database:write',
  'database:read',
  'database:reset',
] as const satisfies readonly Permission[];

/** Colors by what a permission risks: reading, adding, losing data, or the whole hub. */
export const PERMISSIONS: Record<Permission, { color: BadgeColor; description: string }> = {
  'database:write': { color: 'green', description: 'Upload setup, data and commands' },
  'database:read': { color: 'blue', description: 'Read databases, tables and data' },
  'database:reset': { color: 'red', description: 'Delete all data and setup of the database' },
  admin: { color: 'purple', description: 'Manage databases and tokens; implies every permission on all databases' },
};

/** The server's rule for database and token names. */
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function nameError(name: string, existing: string[], kind: 'Database' | 'Token'): string | undefined {
  if (!name) {
    return undefined;
  }
  if (!NAME_PATTERN.test(name)) {
    return 'Use 1 to 64 of A-Z, a-z, 0-9, _ and -, starting with a letter or digit.';
  }
  if (kind === 'Token' && name === 'self') {
    return '"self" is reserved for the caller\'s own token.';
  }
  return existing.includes(name) ? `${kind} ${name} exists.` : undefined;
}

/** Names starting with `_`, like `_admin`: the API refuses to create or delete them. */
export const isSystemToken = (name: string) => name.startsWith('_');

export function errorStatus(err: unknown): number | undefined {
  return isFetchError(err) ? err.status : undefined;
}

/** The problem document's detail, else whatever the error carries. */
export function errorMessage(err: unknown): string {
  if (isFetchError(err)) {
    const data = err.data as { detail?: string; title?: string; message?: string } | undefined;
    return data?.detail ?? data?.title ?? data?.message ?? `${err.status} ${err.statusText ?? ''}`.trim();
  }
  return err instanceof Error ? err.message : String(err);
}

export function notifySuccess(text: string) {
  getAppEvents().publish({ type: AppEvents.alertSuccess.name, payload: [text] });
}
