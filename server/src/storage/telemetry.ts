import { SpanKind, SpanStatusCode, trace, type Span } from "@opentelemetry/api";
import { tracingChannel } from "node:diagnostics_channel";

/** What postgres.js publishes on `postgres:query`; one object per query, start to end. */
type QueryMessage = {
  query: string | null;
  database: string;
  host: string | null;
  port: number | null;
  command: string | null;
  count: number | null;
  error?: Error & { code?: string; severity?: string };
};

// One line, single-spaced, so a TraceQL regex can match it; values are `$n` placeholders.
const queryText = (x: QueryMessage) => x.query?.replace(/\s+/g, " ").trim();

let subscribed = false;

/** A CLIENT span per query run under a recording span; the postgres.js README recipe. */
export function subscribeQuerySpans(): void {
  if (subscribed) return;
  subscribed = true;
  const tracer = trace.getTracer("postgres.js");
  const spans = new WeakMap<QueryMessage, Span>();
  tracingChannel<QueryMessage>("postgres:query").subscribe({
    start(x) {
      if (!trace.getActiveSpan()?.isRecording()) return;
      spans.set(
        x,
        tracer.startSpan(x.database, {
          kind: SpanKind.CLIENT,
          attributes: {
            "db.system.name": "postgresql",
            "db.namespace": x.database,
          },
        }),
      );
    },
    error(x) {
      const span = spans.get(x);
      if (!span) return;
      const err = x.error!;
      span.recordException(err);
      // Only the server's errors carry a SQLSTATE; the driver's own (`CONNECTION_CLOSED`) don't.
      if (err.severity) span.setAttribute("db.response.status_code", err.code);
      // A caller's abort, `runQuery`'s deadline and `statement_timeout` all end in 57014: no fault
      // here. `runQuery` reports the timeouts as `QueryTimeoutError`, for the caller to mark.
      if (err.code !== "57014") {
        span.setAttribute("error.type", err.code ?? err.name);
        span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      }
    },
    // Runs in a stale context: never read the active span here.
    asyncEnd(x) {
      const span = spans.get(x);
      if (!span) return;
      span.setAttributes({
        "db.query.text": queryText(x),
        "db.operation.name": x.command ?? undefined,
        "db.response.returned_rows": x.count ?? undefined,
        "server.address": x.host ?? undefined,
        "server.port": x.port ?? undefined,
      });
      if (x.command) span.updateName(`${x.command} ${x.database}`);
      span.end();
    },
  });
}
