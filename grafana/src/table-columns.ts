import useAsync from 'react-use/lib/useAsync';
import type { DatahubClient } from './client';

/** A table's columns; none for a table the listing lacks. */
export const fetchTableColumns = async (client: DatahubClient, database: string, table: string) =>
  (await client.fetchTables(database)).find((t) => t.name === table)?.columns ?? [];

/** A table's columns, none until both names are known. */
export const useTableColumns = (client: DatahubClient, database?: string, table?: string) =>
  useAsync(
    async () => (database && table ? fetchTableColumns(client, database, table) : []),
    [client, database, table]
  );
