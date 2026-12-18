import { DataSourceWithBackend } from '@grafana/runtime';
import type { CoreApp, DataSourceInstanceSettings, ScopedVars } from '@grafana/data';
import { DatahubClient } from '../client';
import type { Config, PanelQuery } from './types';
import { emptySpec, isSpecRunnable } from './spec';
import { interpolateSpec } from './variables';
import { VariableSupport } from './variable-support';

export class DataSource extends DataSourceWithBackend<PanelQuery, Config> {
  readonly client = new DatahubClient((p) => this.buildResourcesDatasourceUrl(p), this.getRequestHeaders());

  constructor(settings: DataSourceInstanceSettings<Config>) {
    super(settings);
    // Not a field: its narrower type would fail the base class's `variables`.
    this.variables = new VariableSupport(this);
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
