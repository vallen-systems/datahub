import { DataSourceWithBackend } from '@grafana/runtime';
import type { CoreApp, DataSourceInstanceSettings, ScopedVars } from '@grafana/data';
import type { Page } from '@server/types';
import { fetchAllPages, MAX_PAGE_LIMIT } from '../pagination';
import type { Config, Database, PanelQuery, Table } from './types';
import { emptySpec, isSpecRunnable } from './spec';
import { interpolateSpec } from './variables';
import { VariableSupport } from './variable-support';

export class DataSource extends DataSourceWithBackend<PanelQuery, Config> {
  constructor(settings: DataSourceInstanceSettings<Config>) {
    super(settings);
    // Not a field: its narrower type would fail the base class's `variables`.
    this.variables = new VariableSupport(this);
  }

  async fetchDatabases(): Promise<string[]> {
    // No `cursor` key on the first page: `toUrlParams` would send `cursor=`.
    const databases = await fetchAllPages((cursor) =>
      this.getResource<Page<Database>>('databases', { limit: MAX_PAGE_LIMIT, ...(cursor && { cursor }) })
    );
    return databases.map((d) => d.name);
  }

  fetchTables(database: string): Promise<Table[]> {
    return this.getResource(`databases/${encodeURIComponent(database)}/tables`);
  }

  fetchTags(database: string, table: string): Promise<Record<string, string[]>> {
    return this.getResource(`databases/${encodeURIComponent(database)}/tables/${encodeURIComponent(table)}/tags`);
  }

  getDefaultQuery(_app: CoreApp): Partial<PanelQuery> {
    return { spec: emptySpec() };
  }

  /** A query saved before the spec existed still runs, so the server's "re-author it" shows. */
  filterQuery(query: PanelQuery): boolean {
    return !query.spec || isSpecRunnable(query.spec);
  }

  applyTemplateVariables(query: PanelQuery, scopedVars: ScopedVars): PanelQuery {
    return interpolateSpec(query, scopedVars);
  }

  /** Opening a panel query in Explore takes it resolved, since Explore has no dashboard variables. */
  interpolateVariablesInQueries(queries: PanelQuery[], scopedVars: ScopedVars): PanelQuery[] {
    return queries.map((query) => interpolateSpec(query, scopedVars));
  }
}
