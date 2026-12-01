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

/**
 * The whole query, resolution included; a 504 at the route. Under the Grafana plugin's 30 s client
 * timeout, so Grafana shows our 504. Also each statement's cap: the deadline starts first, so that
 * only fires when the process is wedged, with the same answer.
 */
const QUERY_TIMEOUT = 25_000 as Milliseconds;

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

  const deadline = AbortSignal.timeout(QUERY_TIMEOUT);
  const abort = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    return await withStatementTimeout(sql, QUERY_TIMEOUT, async (tx) => {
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
      throw new QueryTimeoutError(QUERY_TIMEOUT);
    }
    // A cancel landing on COMMIT, past `abortable`: the caller's abort all the same.
    if (isStatementTimeout(err) && signal?.aborted) {
      throw new QueryAbortedError(signal.reason, { cause: err });
    }
    throw err;
  }
}
