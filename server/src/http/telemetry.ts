import {
  context,
  isSpanContextValid,
  propagation,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import type { Context } from "hono";
import { routePath } from "hono/route";

const tracer = trace.getTracer("datahub");

/** The span's ids for a log line; none while tracing is unset (all-zero ids). */
function traceFields(span: Span) {
  const ctx = span.spanContext();
  if (!isSpanContextValid(ctx)) return {};
  return {
    trace_id: ctx.traceId,
    span_id: ctx.spanId,
    trace_flags: ctx.traceFlags.toString(16).padStart(2, "0"),
  };
}

/** The request's span, continuing a `traceparent`; `run` puts the rest of the request under it. */
export function startRequestSpan(c: Context) {
  const ctx = propagation.extract(context.active(), c.req.header());
  const parent = trace.getSpanContext(ctx);
  // A local parent is an MCP replay: the /mcp span already counts the request.
  const span = tracer.startSpan(
    c.req.method,
    {
      kind: parent && !parent.isRemote ? SpanKind.INTERNAL : SpanKind.SERVER,
      attributes: { "http.request.method": c.req.method, "url.path": c.req.path },
    },
    ctx,
  );
  return {
    ids: traceFields(span),
    run(next: () => Promise<void>) {
      return context.with(trace.setSpan(ctx, span), next);
    },
    /** `bug`: a fault whatever status answered it, like the 499 of a client that gave up. */
    finish(thrown: unknown, status: number, bug: boolean) {
      // The route even when a `*` middleware answered (413, 415); none for 404 and 405.
      const route = routePath(c, -1);
      if (route !== "/*") {
        span.setAttribute("http.route", route);
        span.updateName(`${c.req.method} ${route}`);
      }
      span.setAttribute("http.response.status_code", status);
      if (status >= 500 || bug) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        // As the line's `err.type`: `HTTPException` keeps the name `Error`.
        span.setAttribute(
          "error.type",
          thrown instanceof Error ? thrown.constructor.name : String(status),
        );
        if (thrown instanceof Error) span.recordException(thrown);
      }
      span.end();
    },
  };
}
