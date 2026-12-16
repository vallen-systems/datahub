import assert from "node:assert/strict";
import postgres from "postgres";
import { QueryAbortedError, QueryTimeoutError } from "#errors.ts";
import type { Milliseconds } from "#types.ts";

/** postgres.js type OIDs: https://www.postgresql.org/docs/current/catalog-pg-type.html */
const TIMESTAMPTZ_OID = 1184;
const INT8_OID = 20;
/** Typing a parameter up front spares the round trip that asks the server for its type. */
export const INT8_ARRAY_OID = 1016;

/** Set by `createSqlClient`. Lets a query bind an `Instant`, which `postgres.Sql` refuses. */
type CustomTypes = { instant: Temporal.Instant; int8: number };

/** The pool. Timestamps are `Instant`s, int8s safe-integer `number`s. */
export type SqlClient = postgres.Sql<CustomTypes>;

/** An open transaction. Its `begin` makes a savepoint. */
export type TransactionSql = postgres.TransactionSql<CustomTypes>;

/** Any handle: pool, transaction or reserved connection. */
export type Sql = postgres.ISql<CustomTypes>;

type SqlClientOptions = Omit<postgres.Options<Record<string, never>>, "types">;

function parseInt8(raw: string): number {
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Value of type int8 exceeds 2^53: ${raw}`);
  }
  return value;
}

/** One type configuration for the server and the tests. */
export function createSqlClient(url: string, options: SqlClientOptions = {}): SqlClient {
  return postgres(url, {
    ...options,
    connection: {
      // Gives up on any lock wait (55P03); `SET LOCAL` overrides it per transaction.
      lock_timeout: 2_000,
      // Ends a transaction left idle this long, such as a read nobody pulls: a leak, not a pause.
      idle_in_transaction_session_timeout: 600_000,
      ...options.connection,
      DateStyle: "ISO",
    },
    types: {
      instant: {
        to: TIMESTAMPTZ_OID,
        from: [TIMESTAMPTZ_OID],
        serialize: (value: Temporal.Instant) => value.toString(),
        parse: (raw: string) => Temporal.Instant.from(raw),
      },
      int8: {
        to: INT8_OID,
        from: [INT8_OID],
        serialize: (value: number) => String(value),
        parse: parseInt8,
        // No string per value. Up to 15 digits always fit a safe integer.
        decode: (x: Buffer, start: number, end: number) => {
          const negative = x[start] === 45; // -
          const digits = negative ? start + 1 : start;
          if (end - digits > 15) return parseInt8(x.toString("latin1", start, end));
          let n = 0;
          for (let i = digits; i < end; i++) n = n * 10 + x[i]! - 48;
          return negative ? -n : n;
        },
      },
    },
  });
}

/**
 * The server's two pools, splitting one connection budget:
 * - `shared`: plain queries, which never wait behind a lease.
 * - `leased`: every `begin` and `reserve`.
 */
export function createPools(
  url: string,
  options: Omit<SqlClientOptions, "max" | "max_pipeline"> = {},
) {
  const pool = (name: string, extra: SqlClientOptions) =>
    createSqlClient(url, {
      connect_timeout: 5,
      // postgres.js would otherwise queue forever; a full pool should fail fast.
      queue_timeout: 5,
      ...options,
      ...extra,
      connection: { ...options.connection, application_name: `datahub-${name}` },
    });
  // A query pipelined on a busy connection waits behind it, past `queue_timeout`: queue it instead.
  const shared = pool("shared", { max: 2, max_pipeline: 1 });
  const leased = pool("leased", { max: 8 });
  const end = (opts?: { timeout?: number }) => Promise.all([shared.end(opts), leased.end(opts)]);
  return {
    shared,
    leased,
    end,
    [Symbol.asyncDispose]: async () => {
      await end();
    },
  };
}

/** The one row of a query that returns exactly one, such as `RETURNING` or an aggregate. */
export function single<T>(rows: readonly T[]): T {
  const [row, ...rest] = rows;
  assert(row !== undefined && rest.length === 0, `Expected exactly one row, got ${rows.length}`);
  return row;
}

/** Match by SQLSTATE: https://www.postgresql.org/docs/current/errcodes-appendix.html */
function isSqlState(err: unknown, sqlState: string): boolean {
  return err instanceof postgres.PostgresError && err.code === sqlState;
}

export function isUniqueViolation(err: unknown): boolean {
  return isSqlState(err, "23505");
}

export function isStatementTimeout(err: unknown): boolean {
  return isSqlState(err, "57014");
}

/** A 57014 from the server or from postgres.js, whose own is not a `PostgresError`. */
function isQueryCanceled(err: unknown): boolean {
  return err instanceof Error && "code" in err && err.code === "57014";
}

type Pending<T> = Promise<T> & { cancel: () => Promise<void> };

/**
 * Await `pending`, cancelling it on the server if `signal` aborts.
 *
 * Timeouts are just another abort: `AbortSignal.timeout(ms)`, alone or under `AbortSignal.any`,
 * with the reason that fired on `QueryAbortedError.reason`. Server-side `statement_timeout` stays
 * the harder backstop, holding even when this process is wedged.
 *
 * Rejects with `QueryAbortedError` whenever a cancel was issued, even if the query won the race,
 * so a result always means the signal never fired. Every other failure is rethrown untouched.
 * A signal that already fired needs no cancel: postgres.js sends a query only once awaited.
 *
 * Await this inside the transaction that issued the query. The cancel is awaited before
 * returning, so the CancelRequest lands while the connection is still held; on a pool handle the
 * connection goes back the moment the query settles. Not `.signal()`: it drops the cancel promise,
 * so nothing could wait.
 *
 * A cancel that fails to connect is swallowed. If the server then sends nothing within
 * `cancel_timeout` (5 s by default), postgres.js destroys the connection; inside `sql.begin` that
 * rejects with `CONNECTION_CLOSED` rather than `QueryAbortedError`.
 */
export async function abortable<T>(
  pending: Pending<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (signal?.aborted) throw new QueryAbortedError(signal.reason);

  let cancelling: Promise<void> | undefined;
  const onAbort = () => {
    cancelling ??= pending.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort);

  let rows: T;
  try {
    rows = await pending;
  } catch (err) {
    // Only a cancel we issued makes this an abort. Reading `signal.aborted` here instead would
    // relabel a genuine failure that the caller merely happened to hang up on straight after.
    if (!cancelling) throw err;
    throw new QueryAbortedError(signal?.reason, { cause: err });
  } finally {
    signal?.removeEventListener("abort", onAbort);
    // A CancelRequest names a backend, not a statement: let it land while we hold the connection.
    if (cancelling) await cancelling;
  }

  // The cancel lost the race. The caller is gone either way, so report the abort it asked for.
  if (cancelling) throw new QueryAbortedError(signal?.reason);
  return rows;
}

/**
 * Run `fn` in a transaction capped by a server-side `statement_timeout`, reporting the expiry as
 * `QueryTimeoutError`.
 *
 * A cancel and a timeout both reject with 57014, and only `abortable` knows which cancels are
 * its own — call it inside `fn` so those are already relabelled when a rejection reaches here.
 */
export async function withStatementTimeout<T>(
  sql: SqlClient,
  timeout: Milliseconds,
  fn: (tx: TransactionSql) => Promise<T>,
): Promise<T> {
  return sql.begin(async (tx) => {
    // SET takes no placeholders, so callers pass an integer this can interpolate.
    await tx.unsafe(`SET LOCAL statement_timeout = ${timeout}`);
    // Only `fn` can hit the cap. A 57014 out of the enclosing COMMIT or ROLLBACK is a late
    // CancelRequest landing, not a deadline.
    return fn(tx).catch((err: unknown) => {
      if (isStatementTimeout(err)) throw new QueryTimeoutError(timeout, { cause: err });
      throw err;
    });
  });
}

/** Socket, postgres.js and SQLSTATE codes a retry can fix. Not 08P01, 53100, 53200: they persist. */
const TRANSIENT_CODES = new Set([
  // Node's, which postgres.js passes through raw at connect.
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "ENOTFOUND",
  "EPIPE",
  // postgres.js's own.
  "CONNECT_TIMEOUT",
  "CONNECTION_CLOSED",
  "CONNECTION_DESTROYED",
  "CONNECTION_ENDED",
  "QUEUE_TIMEOUT",
  "55P03", // lock_not_available
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now
  "53300", // too_many_connections
]);

/** A failure `UnavailableError` stands for. */
export function isTransientError(err: unknown): boolean {
  return (
    err instanceof Error &&
    "code" in err &&
    typeof err.code === "string" &&
    TRANSIENT_CODES.has(err.code)
  );
}

/**
 * `sql.begin` without a callback, until postgres.js has one: disposing rolls it back. `signal`
 * withdraws it while queued, rejecting with `QueryAbortedError`.
 */
export async function openTransaction(
  sql: SqlClient,
  mode: string,
  signal?: AbortSignal,
): Promise<AsyncDisposable & { tx: TransactionSql }> {
  const opened = Promise.withResolvers<TransactionSql>();
  const disposed = Promise.withResolvers<void>();
  const transaction = sql
    .begin(mode, async (tx) => {
      opened.resolve(tx);
      await disposed.promise;
      await tx.rollback();
    })
    .signal(signal);
  // Also keeps a failure after `opened`, e.g. a connection lost while idle, from going unhandled.
  transaction.catch((err: unknown) => {
    // Before the lease no statement ran, so a 57014 is the withdrawal.
    opened.reject(
      signal?.aborted && isQueryCanceled(err)
        ? new QueryAbortedError(signal.reason, { cause: err })
        : err,
    );
  });
  return {
    tx: await opened.promise,
    [Symbol.asyncDispose]: async () => {
      disposed.resolve();
      await transaction.catch(() => {});
    },
  };
}
