import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { describe, expect, test } from "vitest";
import { UnavailableError } from "#errors.ts";
import { createBaseApp } from "#http/factory.ts";
import { SILENT_LOGGER } from "#http/test-utils/index.ts";

const app = createBaseApp(SILENT_LOGGER)
  .get("/error", () => {
    throw new Error("kaboom");
  })
  .get("/non-error", () => {
    const notAnError: unknown = { code: "E_WEIRD" };
    throw notAnError;
  })
  .get("/unavailable", () => {
    throw new UnavailableError();
  })
  .get("/http-exception", () => {
    throw new HTTPException(418, { message: "I'm a teapot" });
  })
  // Typed unreachable — `HTTPException.status` is `ContentfulStatusCode` — but JS callers bypass that.
  .get("/http-exception-304", () => {
    throw new HTTPException(304 as ContentfulStatusCode);
  })
  // How Hono's own bodyLimit/csrf/bearerAuth throw: a prebuilt `res`, and no message.
  .get("/http-exception-res", () => {
    throw new HTTPException(401, {
      res: new Response("Unauthorized", {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer realm="api"', "Content-Type": "text/plain" },
      }),
    });
  })
  // Stands in for `auth()`, which sets these before it throws.
  .get("/headers-then-throw", (c) => {
    c.header("Cache-Control", "private, no-cache");
    c.header("Vary", "Authorization", { append: true });
    c.header("WWW-Authenticate", "Bearer");
    throw new HTTPException(401, { message: "Missing token" });
  });

// `String(err)` used to ride along as `debug`, handing driver internals to any client. The
// non-Error reaches this answer only because the normalizer converts it: Hono re-throws the rest.
test.each(["/error", "/non-error"])(
  "a throw at %s is a 500 that says nothing beyond the status",
  async (path) => {
    const res = await app.request(path);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      status: 500,
      title: "Internal Server Error",
      message: "Internal Server Error",
    });
  },
);

test("unavailable storage is a 503", async () => {
  const res = await app.request("/unavailable");
  expect(res.status).toBe(503);
  expect(res.headers.get("Retry-After")).toBe("5");
  expect(await res.json()).toEqual({
    status: 503,
    title: "Service Unavailable",
    detail: "Temporarily unavailable",
    message: "Temporarily unavailable",
  });
});

describe("HTTPException", () => {
  test("keeps its status and message", async () => {
    const res = await app.request("/http-exception");
    expect(res.status).toBe(418);
    expect(res.headers.get("Content-Type")).toContain("application/problem+json");
    expect(await res.json()).toEqual({
      status: 418,
      title: "I'm a Teapot",
      detail: "I'm a teapot",
      message: "I'm a teapot",
    });
  });

  // The thrown `res` goes entirely, headers included: it describes a body we replace.
  test("carrying a res answers with the problem, not the thrown response", async () => {
    const res = await app.request("/http-exception-res");
    expect(res.status).toBe(401);
    expect(res.headers.get("Content-Type")).toContain("application/problem+json");
    expect(res.headers.get("WWW-Authenticate")).toBeNull();
    // No message on the throw, so the title carries it alone.
    expect(await res.json()).toEqual({
      status: 401,
      title: "Unauthorized",
      message: "Unauthorized",
    });
  });

  // Attaching a body to these throws inside `onError`, which Hono does not catch.
  test("a status that forbids a body is answered without one", async () => {
    const res = await app.request("/http-exception-304");
    expect(res.status).toBe(304);
    expect(await res.text()).toBe("");
  });
});

// Hono's own reply here is text/plain, unlike a route's thrown 404.
describe("unmatched path", () => {
  test("is a 404 problem", async () => {
    const res = await app.request("/nope");
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).toContain("application/problem+json");
    // Nothing was thrown, so the status's reason phrase stands alone as the title.
    expect(await res.json()).toEqual({ status: 404, title: "Not Found", message: "Not Found" });
  });
});

describe("client disconnect", () => {
  test("an aborted request is 499, not the status the route threw", async () => {
    const res = await app.request("/http-exception", { signal: AbortSignal.abort() });
    expect(res.status).toBe(499);
    // Node's `STATUS_CODES` has no 499, so the title is ours.
    expect(await res.json()).toEqual({
      status: 499,
      title: "Client Closed Request",
      message: "Client Closed Request",
    });
  });

  test("keeps the headers set before the throw", async () => {
    const res = await app.request("/headers-then-throw", { signal: AbortSignal.abort() });
    expect(res.status).toBe(499);
    expect(res.headers.get("Cache-Control")).toBe("private, no-cache");
    expect(res.headers.get("Vary")).toBe("Authorization");
    expect(res.headers.get("WWW-Authenticate")).toBe("Bearer");
  });
});
