import { DataSourcePlugin } from '@grafana/data';
import { DataSource } from './datasource';
import { ConfigEditor } from './components/config-editor';
import { QueryEditor } from './components/query-editor';
import type { Config, PanelQuery } from './types';

export const plugin = new DataSourcePlugin<DataSource, PanelQuery, Config>(DataSource)
  .setConfigEditor(ConfigEditor)
  .setQueryEditor(QueryEditor);
