import { getBackendSrv } from '@grafana/runtime';
import { lastValueFrom } from 'rxjs';
import type { Page } from '@server/types';
import type { DatabaseInput, TableInput } from '@server/http/routes/databases/index.schema';
import type {
  CreateTokenRequestInput,
  CreateTokenResponseInput,
  TokenInput,
} from '@server/http/routes/tokens/index.schema';
import { fetchAllPages, type PageParams } from './pagination';

export type Database = DatabaseInput;
export type Table = TableInput;
export type Token = TokenInput;
export type CreatedToken = CreateTokenResponseInput;

/** Tables carry all their columns, and the Go proxy caps a resource response at 1 MiB. */
const TABLE_PAGE_LIMIT = 100;

/** A resource path whose interpolated values are encoded as path segments. */
const path = (strings: TemplateStringsArray, ...values: string[]) =>
  String.raw({ raw: strings }, ...values.map(encodeURIComponent));

/** The DataHub API, reached through the data source's resource proxy. */
export class DatahubClient {
  private readonly url: (path: string) => string;
  private readonly headers: Record<string, string>;

  constructor(url: (path: string) => string, headers: Record<string, string>) {
    this.url = url;
    this.headers = headers;
  }

  fetchCurrentToken = () => this.call<Token>('GET', path`tokens/self`);
  fetchDatabases = () => this.fetchList<Database>(path`databases`);
  fetchTables = (database: string) => this.fetchList<Table>(path`databases/${database}/tables`, TABLE_PAGE_LIMIT);
  fetchTags = (database: string, table: string) =>
    this.call<Record<string, string[]>>('GET', path`databases/${database}/tables/${table}/tags`);
  fetchTokens = () => this.fetchList<Token>(path`tokens`);
  createDatabase = (name: string) => this.call<Database>('POST', path`databases`, { name });
  createToken = (token: CreateTokenRequestInput) => this.call<CreatedToken>('POST', path`tokens`, token);
  deleteDatabase = (name: string) => this.call('DELETE', path`databases/${name}`);
  deleteTable = (database: string, table: string) => this.call('DELETE', path`databases/${database}/tables/${table}`);
  deleteToken = (name: string) => this.call('DELETE', path`tokens/${name}`);

  private fetchList<T>(path: string, limit?: number): Promise<T[]> {
    return fetchAllPages((params) => this.call<Page<T>>('GET', path, undefined, params), limit);
  }

  private async call<T>(method: string, path: string, data?: unknown, params?: PageParams): Promise<T> {
    const res = await lastValueFrom(
      getBackendSrv().fetch<T>({
        method,
        url: this.url(path),
        headers: this.headers,
        data,
        params,
        showErrorAlert: false,
        showSuccessAlert: false,
      })
    );
    return res.data;
  }
}
