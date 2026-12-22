import { CustomVariableSupport, type DataQueryRequest, type DataQueryResponse } from '@grafana/data';
import { from, type Observable } from 'rxjs';
import { fetchTableColumns } from '../table-columns';
import { VariableQueryEditor } from './components/variable-query-editor';
import type { DataSource } from './datasource';
import type { VariableQuery } from './types';
import { resolveName } from './variables';

export class VariableSupport extends CustomVariableSupport<DataSource, VariableQuery> {
  editor = VariableQueryEditor;

  private readonly datasource: DataSource;

  constructor(datasource: DataSource) {
    super();
    this.datasource = datasource;
  }

  getDefaultQuery(): Partial<VariableQuery> {
    return { queryType: 'databases' };
  }

  query(request: DataQueryRequest<VariableQuery>): Observable<DataQueryResponse> {
    return from(this.names(request).then((names) => ({ data: names.map((text) => ({ text })) })));
  }

  private async names({ targets: [query], scopedVars }: DataQueryRequest<VariableQuery>): Promise<string[]> {
    // A provisioned string query is not ours to read.
    if (typeof query !== 'object') {
      return [];
    }
    const database = resolveName(query.database, scopedVars);
    const table = resolveName(query.table, scopedVars);
    const column = resolveName(query.column, scopedVars);
    // Stored queries may lack queryType.
    switch (query.queryType ?? this.getDefaultQuery().queryType) {
      case 'databases': {
        return (await this.datasource.client.fetchDatabases()).map((d) => d.name);
      }
      case 'tables': {
        if (!database) {
          return [];
        }
        return (await this.datasource.client.fetchTables(database)).map((t) => t.name);
      }
      case 'columns': {
        if (!database || !table) {
          return [];
        }
        const columns = await fetchTableColumns(this.datasource.client, database, table);
        return columns.filter((c) => !query.columnKind || c.kind === query.columnKind).map((c) => c.name);
      }
      case 'tagValues': {
        if (!database || !table || !column) {
          return [];
        }
        return this.datasource.client.fetchTagValues(database, table, column);
      }
      default: {
        return [];
      }
    }
  }
}
