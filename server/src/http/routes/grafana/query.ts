import { z } from "@hono/zod-openapi";
import {
  ColumnKindError,
  IncompatibleAggregateFnError,
  QueryTimeoutError,
  QueryTooLargeError,
  UnknownColumnError,
  UnknownDatabaseError,
  UnknownTableError,
} from "#errors.ts";
import { asHttpError } from "#http/error.ts";
import { createOperation, createRouter, timeoutProblem } from "#http/factory.ts";
import { requireDatabase, type AuthPort } from "#http/middleware/auth.ts";
import { addLogFields } from "#http/middleware/logger.ts";
import { jsonContent, jsonContentRequired, problemContent } from "#http/openapi/content.ts";
import { requireToken } from "#http/openapi/security.ts";
import type { Dimension, Query, StoragePort, TimeRange } from "#storage/index.ts";
import type { DatabaseName, Microseconds, Milliseconds } from "#types.ts";
import { effectiveFormat } from "./format.ts";
import { buildFrames, type JsonFrame } from "./frames.ts";
import { QueryRequestSchema, type QuerySpec } from "./query.schema.ts";

/** Under the Grafana plugin's 30 s client timeout, so Grafana shows our 504, not its own. */
const QUERY_TIMEOUT = 25_000 as Milliseconds;

/** The spec plus the range, Grafana's Interval the time buckets' width. Milliseconds end here. */
export function toQuery(
  spec: QuerySpec,
  database: DatabaseName,
  range: TimeRange,
  interval: Milliseconds,
): Query {
  const width = (interval * 1000) as Microseconds;
  const dimensions: Dimension[] = (spec.dimensions ?? []).map((dim) =>
    dim.kind === "time" ? { kind: "time", buckets: { width } } : dim,
  );
  return {
    database,
    table: spec.table,
    // Grafana's range includes `to` at ms precision (`now/d` ends `.999`); ours is half-open in µs.
    range: { from: range.from, to: range.to.add({ milliseconds: 1 }) },
    filters: { tags: spec.filters?.tags ?? {} },
    dimensions,
    aggregations: spec.aggregations,
  };
}

/** Opaque: the shape is the Grafana SDK's, and the only client is our own Go adapter. */
const JsonFramesSchema = z.custom<JsonFrame[]>().openapi({ type: "array" });

export type QueryPort = AuthPort & StoragePort<"query">;

export function createQueryRoute(storage: QueryPort) {
  const router = createRouter();

  router.openapi(
    createOperation(requireToken(storage, "database:read"), {
      method: "post",
      path: "/query",
      hide: true,
      request: {
        body: jsonContentRequired(QueryRequestSchema, "The query to run."),
      },
      responses: {
        200: jsonContent(JsonFramesSchema, "The query result as Grafana JSON data frames."),
        422: problemContent(
          422,
          "The query names an unknown database, table or column, or cannot run.",
        ),
        504: timeoutProblem(QUERY_TIMEOUT),
      },
    }),
    async (c) => {
      const { spec, view, range, intervalMs: interval } = c.req.valid("json");
      const database = requireDatabase(c, spec.database);
      addLogFields(c, { database, table: spec.table });
      const query = toQuery(spec, database, range, interval);
      try {
        const t0 = performance.now();
        const result = await storage.query(query, {
          timeout: QUERY_TIMEOUT,
          signal: c.req.raw.signal,
        });
        const t1 = performance.now();
        const frames = buildFrames(result, query, effectiveFormat(spec, view?.format));
        // On the first frame only: the inspector lists every frame's stats.
        frames[0]!.schema.meta = {
          ...frames[0]!.schema.meta,
          stats: [
            { displayName: "Postgres query time", value: t1 - t0, unit: "ms" },
            { displayName: "Data points", value: result.stats.points },
          ],
        };
        // `c.json`, not `new Response`: a raw response drops the headers middleware prepared.
        return c.json(frames, 200);
      } catch (err) {
        // Refuse, never answer empty: a broken alert rule must not read as no data.
        throw asHttpError(err, {
          422: [
            UnknownDatabaseError,
            UnknownTableError,
            UnknownColumnError,
            ColumnKindError,
            IncompatibleAggregateFnError,
            QueryTooLargeError,
          ],
          504: [QueryTimeoutError],
        });
      }
    },
  );

  return router;
}
