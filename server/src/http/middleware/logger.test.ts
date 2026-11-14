import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import pino from "pino";
import { beforeEach, describe, expect, test } from "vitest";
import { QueryAbortedError, UnavailableError } from "#errors.ts";
import { createBaseApp } from "#http/factory.ts";
import { requestLogger, type LoggerEnv } from "#http/middleware/logger.ts";
import { compress } from "#http/test-utils/index.ts";

// `silent` in vitest does not muzzle pino, so capture the stream. Level formatter as production's.
const lines: Record<string, unknown>[] = [];
const logger = pino(
  { level: "trace", formatters: { level: (label) => ({ level: label }) } },
  { write: (line) => void lines.push(JSON.parse(line)) },
);

const app = createBaseApp(logger)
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
  });

beforeEach(() => {
  lines.length = 0;
});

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
      durationMs: expect.any(Number),
    });
  });
});

describe("request id", () => {
  // The header survives the throw, so a reported 500 can be matched to its line.
  test("an unhandled throw still answers and logs the id", async () => {
    const res = await app.request("/boom");
    expect(res.status).toBe(500);
    expect(res.headers.get("X-Request-Id")).toBe(lines[0]!.requestId);
  });
});

describe("level", () => {
  test("a 5xx logs at error", async () => {
    await app.request("/unavailable");
    expect(lines[0]!.level).toBe("error");
  });
});

describe("errors", () => {
  test("an unhandled throw logs at error, under err", async () => {
    const res = await app.request("/boom");
    expect(res.status).toBe(500);
    expect(lines[0]).toMatchObject({ level: "error", status: 500 });
    expect(lines[0]!.err).toMatchObject({ type: "Error", message: "kaboom" });
  });

  test("a thrown HTTPException is the API working: the status alone carries it", async () => {
    const res = await app.request("/teapot");
    expect(res.status).toBe(418);
    expect(lines[0]).toMatchObject({ level: "info", status: 418 });
    expect(lines[0]!.err).toBeUndefined();
  });

  // A 5xx we chose to send is recoverable and client-caused: it keeps the throw site, so the line
  // says which query timed out, but stays out of the band that means "someone look at this".
  test("a 5xx we chose to send logs at warn, still carrying what threw", async () => {
    const res = await app.request("/timeout");
    expect(res.status).toBe(504);
    expect(lines[0]).toMatchObject({ level: "warn", status: 504 });
    expect(lines[0]!.err).toMatchObject({ message: "Query exceeded 25s" });
  });

  test("unavailable storage logs at warn, keeping the throw", async () => {
    await app.request("/storage-down");
    expect(lines[0]).toMatchObject({ level: "warn", err: { type: "UnavailableError" } });
  });

  // Grafana cancels on every dashboard refresh, so the 499 path is where real bugs hide. Who is
  // left to read the answer does not decide whether the throw was one.
  test("an unhandled throw is an error even once the client is gone", async () => {
    const res = await app.request("/boom", { signal: AbortSignal.abort() });
    expect(res.status).toBe(499);
    expect(lines[0]).toMatchObject({ level: "error", status: 499 });
    expect(lines[0]!.err).toMatchObject({ type: "Error", message: "kaboom" });
  });

  // Grafana's refresh aborts the query: info. An abort the client didn't cause stays an error.
  test.for([
    [499, "info"],
    [500, "error"],
  ] as const)("an aborted query answered %i logs at %s", async ([status, level]) => {
    const signal = status === 499 ? AbortSignal.abort() : undefined;
    const res = await app.request("/aborted", { signal });
    expect(res.status).toBe(status);
    expect(lines[0]).toMatchObject({ level, status });
  });

  // `errorHandler` answers 499 here, so the line's status is not the one that was thrown. Reading
  // the level off the answer would file this under info and drop the only record of the timeout.
  test("a 5xx we chose to send keeps its level once the client is gone", async () => {
    const res = await app.request("/timeout", { signal: AbortSignal.abort() });
    expect(res.status).toBe(499);
    expect(lines[0]).toMatchObject({ level: "warn", status: 499 });
    expect(lines[0]!.err).toMatchObject({ message: "Query exceeded 25s" });
  });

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

describe("body", () => {
  // The body line is written after the response.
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
        requestId: lines[0]!.requestId,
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
