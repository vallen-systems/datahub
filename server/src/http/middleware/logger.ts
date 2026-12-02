import type { HttpBindings } from "@hono/node-server";
import type { Context, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { QueryAbortedError, UnavailableError } from "#errors.ts";
import { CLIENT_CLOSED_REQUEST } from "#http/error.ts";
import { ClientIdleError } from "#http/stream.ts";
import { startRequestSpan } from "#http/telemetry.ts";
import type { Bindings, Logger } from "#logger.ts";

/**
 * `assign` folds a handler's fields into the request's one completion line. Under node-server,
 * `outgoing` holds that line until the response is off the wire, so a streamed body is timed and
 * judged whole; `app.request` has none and writes it at once.
 */
export type LoggerEnv = {
  Bindings: Partial<HttpBindings>;
  Variables: { assign: (bindings: Bindings) => void };
};

/**
 * `assign` for a middleware that publishes its own env, which `Context` being invariant in it puts
 * out of reach. A no-op without this logger (an app not built by `createBaseApp`) and on `/health`.
 */
export function addLogFields(c: Context, bindings: Bindings): void {
  const assign = c.get("assign") as LoggerEnv["Variables"]["assign"] | undefined;
  assign?.(bindings);
}

function resolveLevel(thrown: unknown, status: number) {
  // Nothing threw: a 5xx we merely returned is a real fault.
  if (thrown === undefined) return status < 500 ? "info" : "error";
  // An outage, not a bug: the client retries.
  if (thrown instanceof UnavailableError) return "warn";
  // We cut a body the client stopped reading: nothing broke.
  if (thrown instanceof ClientIdleError) return "info";
  // The client left mid-query: nothing broke.
  if (thrown instanceof QueryAbortedError && status === CLIENT_CLOSED_REQUEST) return "info";
  // A bug is a bug whatever status answered it, including the 499 of a client that gave up.
  if (!(thrown instanceof HTTPException)) return "error";
  // A 5xx we chose to send (the query route's 504 on a too-wide range) is client-caused and
  // recoverable: it belongs next to the error band, not in it. Its own status, not the answered
  // one, which an abort rewrites to 499 — losing the very throw worth keeping.
  return thrown.status < 500 ? "info" : "warn";
}

/** In characters for a text read, bytes for an `arrayBuffer` read. */
const BODY_LOG_LIMIT = 10_000;

const decoder = new TextDecoder();

/** The body the route read, truncated; `undefined` if unread or the read failed. */
async function readBody(c: Context): Promise<string | undefined> {
  // Typed as values, but Hono caches the read's promise.
  const { text, arrayBuffer } = c.req.bodyCache;
  try {
    if (text !== undefined) {
      return (await Promise.resolve(text)).slice(0, BODY_LOG_LIMIT).toWellFormed();
    }
    if (arrayBuffer !== undefined) {
      const buffer = await Promise.resolve(arrayBuffer);
      return decoder.decode(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, BODY_LOG_LIMIT)));
    }
  } catch {}
  return undefined;
}

/**
 * Calls `done` with the outcome once the response is off the wire; at once for a throw or without
 * `outgoing` (`app.request`).
 */
function settle(c: Context<LoggerEnv>, done: (thrown: unknown, status: number) => void) {
  // Unfinalized means nothing answered the throw, and `c.res` would invent a 200.
  const status = c.finalized ? c.res.status : 500;
  const { outgoing } = c.env ?? {};
  if (!outgoing || c.error !== undefined) {
    done(c.error, status);
  }
  // The client left before the response did.
  else if (outgoing.closed) {
    done(undefined, CLIENT_CLOSED_REQUEST);
  } else {
    outgoing.once("close", () => {
      // A body that failed mid-stream is the reason; one cut short without it, a client gone.
      const err = outgoing.errored ?? undefined;
      done(err, outgoing.writableFinished || err ? status : CLIENT_CLOSED_REQUEST);
    });
  }
}

/** The body the route read, on its own line. Not awaited: a pending read must not hold the response. */
function logBody(c: Context, logger: Logger, ids: Bindings) {
  void readBody(c).then((body) => {
    if (body !== undefined) logger.debug({ ...ids, body }, "request body");
  });
}

export function requestLogger(logger: Logger): MiddlewareHandler<LoggerEnv> {
  return createMiddleware<LoggerEnv>(async (c, next) => {
    // Docker probes it every 5 s.
    if (c.req.path === "/health") return next();

    const span = startRequestSpan(c);
    const assigned: Bindings = {};
    c.set("assign", (bindings: Bindings) => void Object.assign(assigned, bindings));

    const start = performance.now();
    try {
      await span.run(next);
    } finally {
      settle(c, (thrown, status) => {
        const level = resolveLevel(thrown, status);
        span.finish(thrown, status, level === "error");
        // Anything above `info` keeps its throw: the status alone never says which query timed out.
        // So does an idle cut, else it reads as a body sent whole.
        const keep = level === "warn" || level === "error" || thrown instanceof ClientIdleError;
        logger[level](
          {
            // First, so a handler's `assign` can never shadow the fields below.
            ...assigned,
            method: c.req.method,
            path: c.req.path,
            status,
            ...span.ids,
            durationMs: Math.round(performance.now() - start),
            ...(keep && thrown !== undefined && { err: thrown }),
          },
          "request",
        );
      });
      if (logger.isLevelEnabled("debug")) logBody(c, logger, span.ids);
    }
  });
}
