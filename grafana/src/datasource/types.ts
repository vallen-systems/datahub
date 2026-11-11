import type { DataSourceJsonData } from '@grafana/data';
import type { DataQuery } from '@grafana/schema';
import type { AggregateFn } from '@server/aggregation';
import type { DatabaseInput, TableInput } from '@server/http/routes/databases/index.schema';
import type {
  AggregationInput,
  DimensionInput,
  Format,
  Grid,
  QuerySpecInput,
  TagFilterInput,
  View,
} from '@server/http/routes/grafana/query.schema';

export type Config = DataSourceJsonData;

export type SecureJsonData = {
  token?: string;
};

// Resource API response types

export type Database = DatabaseInput;
export type Table = TableInput;
export type Column = Table['columns'][number];

// Query API

export type { AggregateFn, Format, Grid };

/** The spec as the editor holds it: unbranded, and unbound until a table is picked. */
export type QuerySpec = Omit<QuerySpecInput, 'database' | 'table'> &
  Partial<Pick<QuerySpecInput, 'database' | 'table'>>;
export type Dimension = DimensionInput;
export type Aggregation = AggregationInput;
export type TagFilter = TagFilterInput;

/** What a panel or alert rule persists. */
export type PanelQuery = DataQuery & {
  spec: QuerySpec;
  view?: View;
};

/** What a Query variable persists: which names it lists. */
export type VariableQuery = DataQuery & {
  queryType: 'databases' | 'tables' | 'columns' | 'tagValues';
  database?: string;
  table?: string;
  /** Unset lists all columns. */
  columnKind?: Column['kind'];
  /** The tag column whose values `tagValues` lists. */
  column?: string;
};

/** Errors when the server union gains a member the checked list lacks. */
type ExpectExhaustive<T extends never> = T;

export const AGGREGATE_FNS = [
  'count',
  'min',
  'max',
  'sum',
  'avg',
  'var',
  'stddev',
  'first',
  'last',
] as const satisfies readonly AggregateFn[];
export type _AggregateFnsExhaustive = ExpectExhaustive<Exclude<AggregateFn, (typeof AGGREGATE_FNS)[number]>>;
