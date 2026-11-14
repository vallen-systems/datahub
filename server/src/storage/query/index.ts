import { QueryAbortedError, QueryTimeoutError } from "#errors.ts";
import type { Milliseconds } from "#types.ts";
import {
  INT8_ARRAY_OID,
  abortable,
  isStatementTimeout,
  withStatementTimeout,
  type SqlClient,
} from "../client.ts";
import { decodeResult } from "./decode.ts";
import { planQuery } from "./plan.ts";
import { renderSql } from "./render.ts";
import { answersEmpty, resolveQuery } from "./resolve.ts";
import type { Query, QueryResult } from "./types.ts";

/** Per statement: at most two extent scans and the aggregation scan, each capped on its own. */
const QUERY_STATEMENT_TIMEOUT = 25_000 as Milliseconds;

/** The whole query, resolution included. Surfaces as `QueryTimeoutError`, a 504 at the route. */
const QUERY_DEADLINE = 30_000 as Milliseconds;

/**
 * Resolve, plan, render, run, decode — one transaction. Under READ COMMITTED each statement has
 * its own snapshot; the grid predicate on the aggregation scan keeps a row that arrived after the
 * extent scan on the grid.
 */
export async function runQuery(
  sql: SqlClient,
  query: Query,
  signal?: AbortSignal,
): Promise<QueryResult> {
  // Bail before opening a transaction if the caller already cancelled.
  if (signal?.aborted) throw new QueryAbortedError(signal.reason);

  const deadline = AbortSignal.timeout(QUERY_DEADLINE);
  const abort = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    return await withStatementTimeout(sql, QUERY_STATEMENT_TIMEOUT, async (tx) => {
      const resolved = await resolveQuery(tx, query, abort);
      if (answersEmpty(resolved)) return decodeResult(resolved, []);
      const { text, params } = renderSql(planQuery(resolved));
      // Every param is cast `::int8[]` in the SQL.
      const typed = params.map((value) => tx.typed(value, INT8_ARRAY_OID));
      const rows = await abortable(tx.unsafe(text, typed).values(), abort);
      return decodeResult(resolved, rows);
    });
  } catch (err) {
    // Our own deadline, not the caller hanging up: report it as the timeout it is.
    if (err instanceof QueryAbortedError && deadline.aborted) {
      throw new QueryTimeoutError(QUERY_DEADLINE);
    }
    // A cancel landing on COMMIT, past `abortable`: the caller's abort all the same.
    if (isStatementTimeout(err) && signal?.aborted) {
      throw new QueryAbortedError(signal.reason, { cause: err });
    }
    throw err;
  }
}
