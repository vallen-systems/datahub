import useAsync from 'react-use/lib/useAsync';
import type { DatahubClient } from './client';

/** A table's columns, none until both names are known. */
export const useTableColumns = (client: DatahubClient, database?: string, table?: string) =>
  useAsync(
    async () => (database && table ? (await client.fetchTable(database, table)).columns : []),
    [client, database, table]
  );
