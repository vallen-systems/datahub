import type { AggregateFn } from "./aggregation.ts";
import type { Column, Milliseconds } from "./types.ts";

export class UnknownDatabaseError extends Error {
  readonly database: string;

  constructor(database: string) {
    super(`Unknown database: ${database}`);
    this.name = "UnknownDatabaseError";
    this.database = database;
  }
}

export class DuplicateDatabaseError extends Error {
  readonly database: string;

  constructor(database: string) {
    super(`Duplicate database: ${database}`);
    this.name = "DuplicateDatabaseError";
    this.database = database;
  }
}

export class UnknownTokenError extends Error {
  readonly token: string;

  constructor(token: string) {
    super(`Unknown token: ${token}`);
    this.name = "UnknownTokenError";
    this.token = token;
  }
}

export class DuplicateTokenError extends Error {
  readonly token: string;

  constructor(token: string) {
    super(`Duplicate token: ${token}`);
    this.name = "DuplicateTokenError";
    this.token = token;
  }
}

export class DuplicateTokenSecretError extends Error {
  constructor() {
    super("A token with this value already exists");
    this.name = "DuplicateTokenSecretError";
  }
}

export class InvalidTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTokenError";
  }
}

export class UnknownTableError extends Error {
  readonly table: string;

  constructor(table: string) {
    super(`Unknown table: ${table}`);
    this.name = "UnknownTableError";
    this.table = table;
  }
}

export class DuplicateTableError extends Error {
  readonly table: string;

  constructor(table: string) {
    super(`Duplicate table: ${table}`);
    this.name = "DuplicateTableError";
    this.table = table;
  }
}

export class UnknownColumnError extends Error {
  readonly table: string;
  readonly column: string;

  constructor(table: string, column: string) {
    super(`Unknown column: ${table}/${column}`);
    this.name = "UnknownColumnError";
    this.table = table;
    this.column = column;
  }
}

export class TableLimitError extends Error {
  readonly database: string;
  readonly max: number;

  constructor(database: string, max: number) {
    super(`Database "${database}" would exceed its limit of ${max} tables`);
    this.name = "TableLimitError";
    this.database = database;
    this.max = max;
  }
}

export class ColumnLimitError extends Error {
  readonly table: string;
  readonly max: number;

  constructor(table: string, max: number) {
    super(`Table "${table}" would exceed its limit of ${max} columns`);
    this.name = "ColumnLimitError";
    this.table = table;
    this.max = max;
  }
}

export class ColumnKindError extends Error {
  readonly table: string;
  readonly column: string;
  readonly expected: Column["kind"];

  constructor(table: string, column: string, expected: Column["kind"]) {
    super(`Not a ${expected}: ${table}/${column}`);
    this.name = "ColumnKindError";
    this.table = table;
    this.column = column;
    this.expected = expected;
  }
}

export class DuplicateColumnError extends Error {
  readonly table: string;
  readonly column: string;

  constructor(table: string, column: string) {
    super(`Duplicate column in table: ${table}/${column}`);
    this.name = "DuplicateColumnError";
    this.table = table;
    this.column = column;
  }
}

export class UnknownAttributeError extends Error {
  readonly attribute: string;

  constructor(attribute: string) {
    super(`Unknown attribute: ${attribute}`);
    this.name = "UnknownAttributeError";
    this.attribute = attribute;
  }
}

export class DuplicateAttributeError extends Error {
  readonly attribute: string;

  constructor(attribute: string) {
    super(`Duplicate attribute: ${attribute}`);
    this.name = "DuplicateAttributeError";
    this.attribute = attribute;
  }
}

export class UnknownAggregateFnError extends Error {
  readonly fn: string;

  constructor(fn: string) {
    super(`Unknown aggregate function: ${fn}`);
    this.name = "UnknownAggregateFnError";
    this.fn = fn;
  }
}

export class IncompatibleAggregateFnError extends Error {
  readonly fn: AggregateFn;
  readonly preAggregateFn: AggregateFn;

  constructor(fn: AggregateFn, preAggregateFn: AggregateFn) {
    super(
      `Incompatible aggregate function: ${fn} over a series pre-aggregated with ${preAggregateFn}`,
    );
    this.name = "IncompatibleAggregateFnError";
    this.fn = fn;
    this.preAggregateFn = preAggregateFn;
  }
}

/** Over a result-size ceiling; `detail` names the count, the ceiling and what to narrow. */
export class QueryTooLargeError extends Error {
  constructor(detail: string) {
    super(`Query too large: ${detail}`);
    this.name = "QueryTooLargeError";
  }
}

export class QueryTimeoutError extends Error {
  constructor(timeout: Milliseconds, options?: ErrorOptions) {
    super(
      `Timed out after ${timeout / 1000} s; narrow the range, filter the tags or select fewer fields`,
      options,
    );
    this.name = "QueryTimeoutError";
  }
}

export class QueryAbortedError extends Error {
  /** The aborting signal's `reason`, e.g. a `TimeoutError` from `AbortSignal.timeout`. */
  readonly reason: unknown;

  constructor(reason?: unknown, options?: ErrorOptions) {
    super("Query aborted by caller", options);
    this.name = "QueryAbortedError";
    this.reason = reason;
  }
}

/** The database is unreachable, restarting, out of connections or locked: retry later. */
export class UnavailableError extends Error {
  constructor(options?: ErrorOptions) {
    super("Temporarily unavailable", options);
    this.name = "UnavailableError";
  }
}
