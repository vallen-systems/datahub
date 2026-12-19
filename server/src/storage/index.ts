import type { HashedToken, Token, TokenName } from "#auth.ts";
import { UnavailableError } from "#errors.ts";
import type {
  ColumnName,
  Database,
  DatabaseName,
  DatabaseSelection,
  ListOptions,
  Milliseconds,
  Page,
  Table,
  TableName,
} from "#types.ts";
import { isTransientError, type Sql, type SqlClient } from "./client.ts";
import * as databases from "./databases.ts";
import { runQuery } from "./query/index.ts";
import type { Query, QueryResult } from "./query/types.ts";
import { read, type ReadQuery, type ReadResult } from "./read.ts";
import * as tables from "./tables.ts";
import * as tags from "./tags.ts";
import * as tokens from "./tokens.ts";
import type { Schema } from "./types.ts";
import { write, type WritePlan, type WriteResult } from "./write.ts";

export type { WritePlan, WriteBatch } from "./write.ts";
export type { Schema } from "./types.ts";
export type { ReadResult, ReadRow } from "./read.ts";
export { planWrite } from "./write.ts";
export { isTagSetTooLarge, MAX_TAG_SET_BYTES } from "./tags.ts";
export type * from "./query/types.ts";
export { edgeDecimals, gridEdge } from "./query/grid.ts";

type Run<S> = <T>(fn: (sql: S) => Promise<T>) => Promise<T>;

/** The only way to a pool, so no method skips the mapping to `UnavailableError`. */
function guard<S>(sql: S): Run<S> {
  return async (fn) => {
    try {
      return await fn(sql);
    } catch (err) {
      if (isTransientError(err)) throw new UnavailableError({ cause: err });
      throw err;
    }
  };
}

/**
 * Every storage operation the rest of the application can perform, bound to the pools.
 * Each method delegates to a domain module in `./`, which take the handle as their first argument.
 * Transient driver failures surface as `UnavailableError`.
 */
export class Storage {
  /** Plain queries only, so auth never queues behind a lease. Typed `Sql`: no `begin` or `reserve`. */
  private readonly shared: Run<Sql>;
  /** Everything that holds a connection. */
  private readonly leased: Run<SqlClient>;

  constructor(pools: { shared: Sql; leased: SqlClient }) {
    this.shared = guard(pools.shared);
    this.leased = guard(pools.leased);
  }

  listDatabases(names: DatabaseSelection, options: ListOptions): Promise<Page<Database>> {
    return this.shared((sql) => databases.listDatabases(sql, names, options));
  }

  createDatabase(name: DatabaseName): Promise<Database> {
    return this.shared((sql) => databases.createDatabase(sql, name));
  }

  deleteData(database: DatabaseName): Promise<void> {
    return this.leased((sql) => databases.deleteData(sql, database));
  }

  deleteTable(database: DatabaseName, table: TableName): Promise<void> {
    return this.leased((sql) => databases.deleteTable(sql, database, table));
  }

  resetDatabase(database: DatabaseName): Promise<void> {
    return this.leased((sql) => databases.resetDatabase(sql, database));
  }

  deleteDatabase(database: DatabaseName): Promise<void> {
    return this.leased((sql) => databases.deleteDatabase(sql, database));
  }

  listTokens(options: ListOptions): Promise<Page<Token>> {
    return this.shared((sql) => tokens.listTokens(sql, options));
  }

  createToken(hashed: HashedToken): Promise<Token> {
    return this.leased((sql) => tokens.createToken(sql, hashed));
  }

  upsertToken(hashed: HashedToken): Promise<void> {
    return this.leased((sql) => tokens.upsertToken(sql, hashed));
  }

  deleteToken(name: TokenName): Promise<void> {
    return this.shared((sql) => tokens.deleteToken(sql, name));
  }

  resolveToken(tokenHash: Uint8Array): Promise<Token | null> {
    return this.shared((sql) => tokens.resolveToken(sql, tokenHash));
  }

  getSchema(database: DatabaseName): Promise<Schema> {
    return this.shared((sql) => tables.readSchema(sql, database));
  }

  listTables(database: DatabaseName, options: ListOptions): Promise<Page<Table>> {
    return this.shared((sql) => tables.listTables(sql, database, options));
  }

  /** Run `prepare` on the whole schema and store its plan, in one transaction. */
  write<P extends WritePlan>(
    database: DatabaseName,
    prepare: (schema: Schema) => P,
  ): Promise<WriteResult<P>> {
    return this.leased((sql) => write(sql, database, prepare));
  }

  /** Each tag column of the table with its distinct values. */
  listTags(database: DatabaseName, table: TableName): Promise<Record<ColumnName, string[]>> {
    return this.shared((sql) => tags.listTags(sql, database, table));
  }

  listTagValues(
    database: DatabaseName,
    table: TableName,
    column: ColumnName,
    options: ListOptions,
  ): Promise<Page<string>> {
    return this.shared((sql) => tags.listTagValues(sql, database, table, column, options));
  }

  query(
    query: Query,
    options: { timeout: Milliseconds; signal?: AbortSignal },
  ): Promise<QueryResult> {
    return this.leased((sql) => runQuery(sql, query, options));
  }

  read(
    query: ReadQuery,
    options: { timeout: Milliseconds; signal?: AbortSignal; probe?: boolean },
  ): Promise<ReadResult> {
    return this.leased((sql) => read(sql, query, options));
  }
}

/**
 * A view of `Storage` narrowed to the methods `K`. Routes declare the port they need so a
 * test fake implementing just those methods is complete — no cast to the full class. Method
 * types are taken from the class (`Pick` semantics) so a port cannot drift from the real
 * signatures.
 */
export type StoragePort<K extends keyof Storage> = Pick<Storage, K>;
