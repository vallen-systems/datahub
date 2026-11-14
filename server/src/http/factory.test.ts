import { z } from "@hono/zod-openapi";
import { describe, expect, test } from "vitest";
import { createBaseApp, createOperation, createPublicOperation, createRouter } from "./factory.ts";
import {
  jsonContent,
  jsonContentRequired,
  problemContent,
  type ProblemResponse,
} from "./openapi/content.ts";
import { requireToken } from "./openapi/security.ts";
import { compress, SILENT_LOGGER } from "./test-utils/index.ts";

const NameSchema = z.object({ name: z.string() });

const router = createRouter().openapi(
  createPublicOperation({
    method: "post",
    path: "/",
    request: { body: jsonContentRequired(NameSchema, "The name.") },
    responses: {
      200: { content: { "application/json": { schema: NameSchema } }, description: "Echo" },
    },
  }),
  (c) => c.json(c.req.valid("json"), 200),
);

const app = createBaseApp(SILENT_LOGGER).route("/", router);

const post = (contentType: string, body: string, init?: RequestInit) =>
  app.request("/", { method: "POST", headers: { "Content-Type": contentType }, body, ...init });

describe("validation default hook", () => {
  test("application/json reaches the handler", async () => {
    const res = await post("application/json", JSON.stringify({ name: "ok" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: "ok" });
  });

  // Media types are case-insensitive (RFC 9110 §8.3.1) and Hono parses them so.
  test("a case-variant JSON content type reaches the handler", async () => {
    const res = await post("Application/JSON", JSON.stringify({ name: "ok" }));
    expect(res.status).toBe(200);
  });

  test("media type parameters reach the handler", async () => {
    const res = await post("application/json; charset=utf-8", JSON.stringify({ name: "ok" }));
    expect(res.status).toBe(200);
  });

  // Hono can't parse these, so they must not reach the schema as `{}`.
  test.each(["application/json;", "application/json ;charset=utf-8", "application/json;charset"])(
    "%s is 415, not a field error for an unparsed body",
    async (contentType) => {
      const res = await post(contentType, JSON.stringify({ name: "ok" }));
      expect(res.status).toBe(415);
    },
  );

  test("a valid JSON body sent as text/plain is 415, not a field error", async () => {
    const res = await post("text/plain", JSON.stringify({ name: "ok" }));
    expect(res.status).toBe(415);
    expect((await res.json()).errors).toBeUndefined();
  });

  test.each([
    // Bytes, not a string: a string body gets an implicit text/plain.
    ["a body", new TextEncoder().encode(JSON.stringify({ name: "ok" })), 415],
    ["no body", undefined, 400],
  ])("no content type with %s is %i", async (_, body, status) => {
    const res = await app.request("/", { method: "POST", body });
    expect(res.status).toBe(status);
  });

  test("a body that really does violate the schema is a 400 problem", async () => {
    const res = await post("application/json", JSON.stringify({ name: 42 }));
    expect(res.status).toBe(400);
    expect(res.headers.get("Content-Type")).toBe("application/problem+json");
    expect(await res.json()).toMatchObject({
      status: 400,
      message: "Validation failed",
      errors: [{ field: "name", code: "invalid_type" }],
    });
  });

  // The hook returns its answer instead of throwing, so it never reaches `errorHandler` and the
  // client keeps the real status. A hook that threw would make every one of these a 499 in the
  // logs, hiding a client sending bad requests behind a client that hung up.
  test("an aborted request with an invalid body is the plain 400", async () => {
    const res = await post("application/json", "{}", { signal: AbortSignal.abort() });
    expect(res.status).toBe(400);
    expect((await res.json()).errors).toMatchObject([{ field: "name" }]);
  });
});

describe("body limit", () => {
  const limit = 1024 * 1024;
  // `{"name":"` + `"}` around the padding.
  const bodyOfSize = (bytes: number) => `{"name":"${"x".repeat(bytes - 11)}"}`;

  // Inclusive, as the original server was: an uploader batching to exactly 1 MiB keeps working.
  test("a body of exactly 1 MiB reaches the handler", async () => {
    const res = await post("application/json", bodyOfSize(limit));
    expect(res.status).toBe(200);
  });

  test("one byte more is a 413 problem naming the limit", async () => {
    const res = await post("application/json", bodyOfSize(limit + 1));
    expect(res.status).toBe(413);
    expect(res.headers.get("Content-Type")).toBe("application/problem+json");
    expect(await res.json()).toEqual({
      status: 413,
      title: "Content Too Large",
      detail: "Body exceeds the 1048576 byte limit",
      message: "Body exceeds the 1048576 byte limit",
    });
  });

  // Ahead of routing, so ahead of every route's auth: an unkeyed caller is refused just as cheaply.
  test("an oversized body is refused before routing, not answered 404", async () => {
    const res = await app.request("/nowhere", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bodyOfSize(limit + 1),
    });
    expect(res.status).toBe(413);
  });

  // With `Content-Length`, as real clients send it: the decompressed bytes must be counted anyway.
  test.each([
    [limit, 200],
    [limit + 1, 413],
  ])("a gzip body decompressing to %i bytes is %i", async (size, status) => {
    const body = await compress(bodyOfSize(size), "gzip");
    const res = await app.request("/", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
        "Content-Length": String(body.byteLength),
      },
      body,
    });
    expect(res.status).toBe(status);
  });

  // Empty stored blocks decompress to nothing, so only the wire bytes can refuse them.
  test("a deflate body over 1 MiB decompressing to nothing is a 413", async () => {
    const emptyBlock = [0x00, 0x00, 0x00, 0xff, 0xff];
    const blocks = new Uint8Array(2 + Math.ceil(limit / emptyBlock.length) * emptyBlock.length);
    blocks.set([0x78, 0x01]);
    for (let i = 2; i < blocks.length; i += emptyBlock.length) blocks.set(emptyBlock, i);
    const res = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Encoding": "deflate" },
      body: blocks,
    });
    expect(res.status).toBe(413);
  });
});

// The derived entries are absent from the route type on purpose — see `createOperation`.
const problemsOf = (route: { responses: object }) =>
  route.responses as Record<number, ProblemResponse>;

describe("createPublicOperation", () => {
  test("a JSON body derives the 400, 413 and 415 the runtime answers", () => {
    const route = createPublicOperation({
      method: "post",
      path: "/",
      request: { body: jsonContentRequired(NameSchema, "The name.") },
      responses: { 201: { description: "Created." } },
    });
    expect(Object.keys(route.responses)).toEqual(["201", "400", "413", "415"]);
    const problem = problemsOf(route)[400]!.content["application/problem+json"];
    expect(problemsOf(route)[400]!.description).toBe("Schema violation in the body.");
    // No derived example: the offending fields are the operation's, and the generic component
    // example on `ProblemSchema` stands in.
    expect(problem.examples).toBeUndefined();
  });

  test("a query derives a 400 and no 415", () => {
    const route = createPublicOperation({
      method: "get",
      path: "/",
      request: { query: z.object({ q: z.string() }) },
      responses: { 200: { description: "Ok." } },
    });
    expect(Object.keys(route.responses)).toEqual(["200", "400"]);
    expect(problemsOf(route)[400]!.description).toBe("Schema violation in the query.");
  });

  test("every validated part names itself in the 400 description", () => {
    const route = createPublicOperation({
      method: "post",
      path: "/{id}",
      request: {
        params: z.object({ id: z.uuid() }),
        query: z.object({ q: z.string() }),
        body: jsonContentRequired(NameSchema, "The name."),
      },
      responses: { 201: { description: "Created." } },
    });
    expect(problemsOf(route)[400]!.description).toBe(
      "Schema violation in the path parameters, query or body.",
    );
  });

  test("a request-less operation derives nothing", () => {
    const route = createPublicOperation({
      method: "get",
      path: "/",
      responses: { 200: { description: "Ok." } },
    });
    expect(Object.keys(route.responses)).toEqual(["200"]);
  });

  test("a stated 400 wins over the derived one", () => {
    const explicit = problemContent(400, "The id is not a UUID.");
    const route = createPublicOperation({
      method: "delete",
      path: "/{id}",
      request: { params: z.object({ id: z.uuid() }) },
      responses: { 204: { description: "Deleted." }, 400: explicit },
    });
    expect(route.responses[400]).toBe(explicit);
  });

  // The config the factory accepts, and the three it refuses: `tsc` checks them all.
  // oxlint-disable-next-line vitest/expect-expect
  test("refuses a config the factory cannot honor", () => {
    createPublicOperation({
      method: "post",
      path: "/",
      tags: ["vjson"],
      request: { body: jsonContentRequired(NameSchema, "The name.") },
      responses: { 201: { description: "Created." } },
    });

    createPublicOperation({
      method: "post",
      path: "/",
      // @ts-expect-error a tag not in TAGS
      tags: ["vjsonn"],
      responses: { 201: { description: "Created." } },
    });
    createPublicOperation({
      method: "post",
      path: "/",
      // @ts-expect-error auth nothing enforces: only the contract of `createOperation` states it
      security: [{ Bearer: [] }],
      responses: { 201: { description: "Created." } },
    });
    createPublicOperation({
      method: "post",
      path: "/",
      // @ts-expect-error an optional body: the library would skip validation on a mismatch
      request: { body: jsonContent(NameSchema, "The name.") },
      responses: { 201: { description: "Created." } },
    });
  });
});

describe("createOperation", () => {
  const manage = requireToken({ resolveToken: async () => null }, "admin");

  test("folds the auth contract whole", () => {
    const route = createOperation(manage, {
      method: "get",
      path: "/",
      responses: { 200: { description: "Ok." } },
    });
    expect(Object.keys(route.responses)).toEqual(["200", "401", "403", "503"]);
  });

  test("derives beneath the fold, explicit entries on top", () => {
    const route = createOperation(manage, {
      method: "post",
      path: "/",
      request: { body: jsonContentRequired(NameSchema, "The name.") },
      responses: { 201: { description: "Created." } },
    });
    expect(Object.keys(route.responses)).toEqual(["201", "400", "401", "403", "413", "415", "503"]);
  });
});
