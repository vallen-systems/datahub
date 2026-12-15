import { serve } from "@hono/node-server";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { QueryAbortedError, UnavailableError } from "#errors.ts";
import { createBaseApp } from "#http/factory.ts";
import { requestLogger, type LoggerEnv } from "#http/middleware/logger.ts";
import { ClientIdleError } from "#http/stream.ts";
import { compress } from "#http/test-utils/index.ts";
import { recordSpans } from "#test-utils/spans.ts";

const spans = recordSpans();

// `silent` in vitest does not muzzle pino, so capture the stream. Level formatter as production's.
const lines: Record<string, unknown>[] = [];
const logger = pino(
  { level: "trace", formatters: { level: (label) => ({ level: label }) } },
  { write: (line) => void lines.push(JSON.parse(line)) },
);

// Each sends a chunk, then ends this way a little later, once its headers are out.
const ENDINGS: Record<string, (ctrl: ReadableStreamDefaultController<Uint8Array>) => void> = {
  drain: (ctrl) => ctrl.close(),
  idle: (ctrl) => ctrl.error(new ClientIdleError("Client idle")),
  hang: () => {},
};

function bodyEnding(end: string) {
  return new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(new TextEncoder().encode("a"));
      setTimeout(() => ENDINGS[end]!(ctrl), 50);
    },
  });
}

let entered = Promise.withResolvers<void>();

const app = createBaseApp(logger)
  .get("/health", (c) => c.json({ status: "ok" }))
  .get("/ok", (c) => c.json({ ok: true }))
  .post("/echo", async (c) => c.json(await c.req.json()))
  .post("/bytes", async (c) => c.body(await c.req.arrayBuffer()))
  .post("/unread", (c) => c.body(null, 204))
  .post("/pending", (c) => {
    void c.req.text();
    return c.body(null, 204);
  })
  .get("/unavailable", (c) => c.json({ status: "down" }, 503))
  .get("/boom", () => {
    throw new Error("kaboom");
  })
  .get("/teapot", () => {
    throw new HTTPException(418, { message: "I'm a teapot" });
  })
  // How the query route reports a statement timeout: a 5xx we chose to send.
  .get("/timeout", () => {
    throw new HTTPException(504, { message: "Query exceeded 25s" });
  })
  .get("/aborted", () => {
    throw new QueryAbortedError();
  })
  .get("/storage-down", () => {
    throw new UnavailableError();
  })
  .get("/non-error", () => {
    const notAnError: unknown = { code: "E_WEIRD" };
    throw notAnError;
  })
  .get("/stream/:end", (c) => c.body(bodyEnding(c.req.param("end"))))
  .get("/late", async (c) => {
    entered.resolve();
    await new Promise((resolve) => c.req.raw.signal.addEventListener("abort", resolve));
    return c.text("late");
  });

beforeEach(() => {
  lines.length = 0;
});

/** The one span of the first line's trace. */
async function span() {
  const [only, ...rest] = await spans(lines[0]!.trace_id as string);
  expect(rest).toEqual([]);
  return only!;
}

describe("completion line", () => {
  test("is the only line a request writes, and names what was served", async () => {
    await app.request("/ok");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: "info",
      msg: "request",
      method: "GET",
      path: "/ok",
      status: 200,
      trace_id: expect.stringMatching(/^[0-9a-f]{32}$/),
      durationMs: expect.any(Number),
    });
    expect(await span()).toMatchObject({
      name: "GET /ok",
      kind: SpanKind.SERVER,
      attributes: {
        "http.request.method": "GET",
        "url.path": "/ok",
        "http.route": "/ok",
        "http.response.status_code": 200,
      },
      status: { code: SpanStatusCode.UNSET },
    });
  });

  test("continues an incoming trace", async () => {
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const parentId = "00f067aa0ba902b7";
    await app.request("/ok", { headers: { traceparent: `00-${traceId}-${parentId}-01` } });
    expect(lines[0]).toMatchObject({ trace_id: traceId, trace_flags: "01" });
    expect((await span()).parentSpanContext).toMatchObject({ spanId: parentId, isRemote: true });
  });

  // No route answered a 404; a `*` middleware answered the 405.
  test.each([
    ["GET", "/nope", 404],
    ["DELETE", "/ok", 405],
  ])("%s %s (%i) names no route", async (method, path, status) => {
    await app.request(path, { method });
    const { name, attributes } = await span();
    expect(name).toBe(method);
    expect(attributes["http.response.status_code"]).toBe(status);
    expect(attributes).not.toHaveProperty("http.route");
  });

  test("/health writes no line and no span", async () => {
    expect((await app.request("/health")).status).toBe(200);
    await new Promise((resolve) => setImmediate(resolve));
    expect(lines).toEqual([]);
    expect(await spans()).toEqual([]);
  });
});

describe("level", () => {
  // `err` is the throw's type when the line keeps it. A span is ERROR, with `error.type`, at any
  // 5xx or error-level line.
  test.for([
    // Nothing threw: a 5xx we merely returned is a real fault.
    ["/unavailable", false, 503, "error", undefined, "503"],
    ["/boom", false, 500, "error", "Error", "Error"],
    // Grafana cancels on every refresh, so the 499 path is where real bugs hide.
    ["/boom", true, 499, "error", "Error", "Error"],
    // The API working: the status alone carries it.
    ["/teapot", false, 418, "info", undefined, undefined],
    // A 5xx we chose to send is recoverable: out of the error band, but the line says which query
    // timed out. Also once `errorHandler` answers 499, which would read as info.
    ["/timeout", false, 504, "warn", "HTTPException", "HTTPException"],
    ["/timeout", true, 499, "warn", "HTTPException", undefined],
    // Grafana's refresh aborts the query. An abort the client didn't cause stays an error.
    ["/aborted", true, 499, "info", undefined, undefined],
    ["/aborted", false, 500, "error", "QueryAbortedError", "QueryAbortedError"],
    // An outage, not a bug.
    ["/storage-down", false, 503, "warn", "UnavailableError", "UnavailableError"],
  ] as const)(
    "%s (client gone: %s) answers %i, logs at %s with err %s, span error %s",
    async ([path, gone, status, level, err, errorType]) => {
      const res = await app.request(path, { signal: gone ? AbortSignal.abort() : undefined });
      expect(res.status).toBe(status);
      expect(lines).toMatchObject([{ level, status }]);
      expect((lines[0]!.err as { type: string } | undefined)?.type).toBe(err);
      const { attributes, status: spanStatus } = await span();
      expect(attributes["error.type"]).toBe(errorType);
      expect(spanStatus.code).toBe(errorType ? SpanStatusCode.ERROR : SpanStatusCode.UNSET);
    },
  );
});

describe("errors", () => {
  // The one case where nothing answered: no normalizer, and Hono re-throws a non-Error past
  // `onError`. Reading `c.res` alone would fabricate a 200 and call the crash a success.
  test("a throw that escapes is a 500, not the response Hono invents", async () => {
    const bare = new Hono<LoggerEnv>().use(requestLogger(logger)).get("/escape", (): never => {
      const notAnError: unknown = { code: "E_WEIRD" };
      throw notAnError;
    });
    await expect(bare.request("/escape")).rejects.toMatchObject({ code: "E_WEIRD" });
    expect(lines[0]).toMatchObject({ level: "error", status: 500 });
  });

  // `errorNormalizer` runs inside this middleware, so the line carries its `Error` — inspected,
  // not stringified: `[object Object]` would leave the operator nothing to go on.
  test("a non-Error throw carries what the normalizer made of it", async () => {
    await app.request("/non-error");
    expect(lines[0]!.err).toMatchObject({ message: "Non-Error thrown: { code: 'E_WEIRD' }" });
  });
});

// Real sockets: `app.request` has no `outgoing`, so it writes the line at once.
describe("streamed body", () => {
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  let origin: string;
  beforeAll(async () => {
    if (!server.listening) await once(server, "listening");
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => void server.close());

  const line = async () => {
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    return lines[0]!;
  };

  test("logs its one line once the body is sent, timing all of it", async () => {
    const res = await fetch(`${origin}/stream/drain`);
    expect(await res.text()).toBe("a");
    expect(await line()).toMatchObject({ level: "info", status: 200 });
    expect(lines[0]!.durationMs).toBeGreaterThanOrEqual(40);
  });

  // Info, yet keeping the throw: else the cut reads as a full body.
  test("a body cut for an idle client logs at info, keeping the throw", async () => {
    const res = await fetch(`${origin}/stream/idle`);
    await expect(res.text()).rejects.toThrow();
    expect(await line()).toMatchObject({
      level: "info",
      status: 200,
      err: { type: "ClientIdleError" },
    });
  });

  // The span ends with the line, in the `close` callback that lost the request's async context.
  test("a client that leaves mid-body logs 499 at info, as does its span", async () => {
    const abort = new AbortController();
    const res = await fetch(`${origin}/stream/hang`, { signal: abort.signal });
    await res.body!.getReader().read();
    abort.abort();
    expect(await line()).toMatchObject({ level: "info", status: 499 });
    expect(await span()).toMatchObject({
      attributes: { "http.response.status_code": 499 },
      status: { code: SpanStatusCode.UNSET },
    });
  });

  test("a client that leaves before the headers logs 499 at info", async () => {
    entered = Promise.withResolvers();
    const abort = new AbortController();
    const res = fetch(`${origin}/late`, { signal: abort.signal }).catch(() => {});
    await entered.promise;
    abort.abort();
    await res;
    expect(await line()).toMatchObject({ level: "info", status: 499 });
  });
});

describe("body", () => {
  // The body line waits for the route's body read.
  const settled = () => new Promise((resolve) => setImmediate(resolve));

  test("debug logs the decompressed body on its own line", async () => {
    await app.request("/echo", {
      method: "POST",
      headers: { "Content-Encoding": "gzip" },
      body: await compress('{"a":1}', "gzip"),
    });
    await expect
      .poll(() => lines[1])
      .toMatchObject({
        level: "debug",
        msg: "request body",
        trace_id: lines[0]!.trace_id,
        body: '{"a":1}',
      });
  });

  // A cut emoji becomes U+FFFD, never a lone surrogate.
  test.each([
    ["/echo", 4_999],
    ["/bytes", 2_499],
  ])("%s logs the first 10 kB", async (path, emojis) => {
    await app.request(path, { method: "POST", body: JSON.stringify("😀".repeat(6_000)) });
    await expect.poll(() => lines[1]?.body).toBe(`"${"😀".repeat(emojis)}�`);
  });

  test.each([
    ["unread", "/unread", {}],
    ["failed to read", "/echo", { "Content-Encoding": "gzip" }],
  ])("a body %s is left out", async (_, path, headers) => {
    await app.request(path, { method: "POST", headers, body: "not gzip" });
    // A poll can't prove a line never comes.
    await settled();
    expect(lines).toHaveLength(1);
  });

  test("a read left pending does not hold the response", async () => {
    // A declared length skips the body limit's buffering, so the route gets the open stream.
    const res = await app.request("/pending", {
      method: "POST",
      headers: { "Content-Length": "1" },
      body: new ReadableStream(), // never closes
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(204);
  });
});
