import { describe, expect, test, vi } from "vitest";
import { DELTA_T_FN, STAT_FNS } from "#http/routes/vjson/constants.ts";
import { AUTH_HEADER, createTestToken, SILENT_LOGGER } from "#http/test-utils/index.ts";
import type { Storage } from "#storage/index.ts";
import pkg from "../../package.json" with { type: "json" };
import { createApp } from "./app.ts";

const DATABASE = "plant-a";

// Only the methods a test here reaches need a stub; everything else is stopped by auth. This cast is compiler-blind — new middleware dependencies must be added by hand.
// Held apart from the object: read back off the `Storage` cast it would be an unbound method.
const resolveToken = vi.fn<Storage["resolveToken"]>(async () => null);

const mockStorage = {
  createDatabase: vi.fn<Storage["createDatabase"]>(async (name) => ({
    name,
    createdAt: Temporal.Now.instant(),
  })),
  createToken: vi.fn<Storage["createToken"]>(),
  listDatabases: vi.fn<Storage["listDatabases"]>(async () => ({ items: [] })),
  getSchema: vi.fn<Storage["getSchema"]>(async () => ({ tables: [], attributes: [] })),
  resolveToken,
} as unknown as Storage;

const app = createApp(mockStorage, SILENT_LOGGER);

const probe = (method: string, path: string) =>
  app.request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: method === "GET" || method === "DELETE" ? undefined : "{}",
  });

describe("GET /health", () => {
  test("returns 200 with status ok", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  test("the one unauthenticated route sends no cache directives", async () => {
    const res = await app.request("/health");
    expect(res.headers.get("Cache-Control")).toBeNull();
    expect(res.headers.get("Vary")).toBeNull();
  });
});

// Both are public, like /health.
describe("API documentation", () => {
  test("GET /openapi.json serves a 3.1 document", async () => {
    const res = await app.request("/openapi.json");
    expect(res.status).toBe(200);
    const spec = await res.json();
    expect(spec.openapi).toBe("3.1.0");
    // Not a literal: the version lives in package.json alone.
    expect(spec.info.version).toBe(pkg.version);
  });

  // The column schema is a bare string carrying the grammar as prose — `VirtualChannelAttributeSchema`
  // records why — so this description is where a reader of the document learns the vocabulary or
  // nowhere. Its entries are hand-written beside `STAT_FNS`, so a tenth function can reach the
  // parser and miss the prose.
  test("the document states every function of the column grammar", async () => {
    const spec = await (await app.request("/openapi.json")).json();
    const { description } = spec.components.schemas.VjsonVirtualChannelAttribute;
    for (const fn of [...Object.values(STAT_FNS), DELTA_T_FN]) {
      expect(description).toContain(`${fn}(`);
    }
  });

  test("GET /docs serves the reference UI", async () => {
    const res = await app.request("/docs");
    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/"url":\s*"\.\/openapi\.json"/);
  });
});

// Guards sit on each router or route, never once at the mount, so a new one that forgets its
// guard would be publicly reachable. Assert every protected path rejects a bare request. The
// 401 doubles as the route-wiring check — a moved or misspelled mount would 404 here with all
// route tests still green, since those mount their router at "/" and never touch the real mount
// path. This table pins the real paths (the document moves with a moved mount, so the sweep
// below cannot), so every mounted router must keep a path here.
describe("auth", () => {
  test.each([
    ["GET", "/v1/tokens/self"],
    ["GET", "/v1/tokens"],
    ["POST", "/v1/tokens"],
    ["GET", "/v1/databases"],
    ["GET", "/upload/vjson/v1/setup"],
    ["POST", "/upload/vjson/v1/setup"],
    ["POST", "/upload/vjson/v1/data"],
    ["POST", "/upload/vjson/v1/commands"],
    ["DELETE", "/upload/vjson/v1/dev/timeseriesdata"],
    ["GET", "/upload/vjson/v1/dev/recreate"],
    ["GET", "/v1/databases/x/tables/t/tags"],
    ["GET", "/v1/databases/x/tables/t/tags/c/values"],
    ["POST", "/v1/grafana/query"],
    ["POST", "/influx/write"],
    ["POST", "/mcp"],
  ])("%s %s requires a token", async (method, path) => {
    const res = await probe(method, path);
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("private, no-cache");
  });

  // The table above probes one path per router; this sweep covers the unprobed siblings: every
  // operation the served document declares secured must reject a bare request, so one wired with
  // `createPublicOperation` or the wrong contract by mistake fails here without a hand-kept list.
  test("every secured documented operation rejects a bare request", async () => {
    const spec = await (await app.request("/openapi.json")).json();
    const operations = Object.entries(
      spec.paths as Record<string, Record<string, { security?: unknown[] }>>,
    ).flatMap(([path, byMethod]) =>
      Object.entries(byMethod).map(([method, operation]) => ({ method, path, operation })),
    );
    const secured = operations.filter(({ operation }) => operation.security !== undefined);
    // If this shrinks to the public rest, the sweep is asserting nothing — the document broke.
    expect(secured.length).toBeGreaterThan(operations.length / 2);
    for (const { method, path } of secured) {
      // Any value matches a path parameter; auth answers before validation ever sees it.
      const res = await probe(method.toUpperCase(), path.replaceAll(/\{[^}]+\}/g, "x"));
      expect(res.status, `${method.toUpperCase()} ${path}`).toBe(401);
    }
  });
});

// No token needed: auth is per route.
test("a wrong method on a known path is a 405 problem with Allow", async () => {
  const res = await app.request("/v1/tokens", { method: "PATCH" });
  expect(res.status).toBe(405);
  expect(res.headers.get("Allow")).toBe("POST, GET, HEAD");
  expect(res.headers.get("Content-Type")).toContain("application/problem+json");
  expect(await res.json()).toEqual({
    status: 405,
    title: "Method Not Allowed",
    message: "Method Not Allowed",
  });
});

// The database check runs in each handler, so each mount pins it. Valid bodies: the check follows
// validation, and the stubs above leave storage unreached.
describe("database check", () => {
  const SETUP = { attributes: {}, virtual_channels: { v: { attributes: ["AbsDateTime"] } } };
  const QUERY = {
    spec: { version: 1, database: "other", table: "t", aggregations: [{ column: "c", fn: "avg" }] },
    range: { from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" },
    intervalMs: 1000,
  };
  const request = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  // Both pass every mount's permission check, so only the handler's database check can refuse.
  const NOT_ONE_DATABASE = [
    createTestToken(["admin"], "*"),
    createTestToken(["database:write", "database:reset"], [DATABASE, "other"]),
  ];

  test.each([
    ["GET", "/upload/vjson/v1/setup", undefined],
    ["POST", "/upload/vjson/v1/setup", SETUP],
    ["POST", "/upload/vjson/v1/data", { data: [] }],
    ["POST", "/upload/vjson/v1/commands", { commands: [] }],
    ["DELETE", "/upload/vjson/v1/dev/timeseriesdata", undefined],
    ["GET", "/upload/vjson/v1/dev/recreate", undefined],
  ])("%s %s refuses a token not naming exactly one database", async (method, path, body) => {
    for (const token of NOT_ONE_DATABASE) {
      resolveToken.mockResolvedValueOnce(token);
      const res = await request(method, path, body);
      expect(res.status).toBe(403);
      expect((await res.json()).message).toBe("Token must name exactly one database");
    }
  });

  // "other" exists or not alike: refused before storage is asked.
  test.each([
    ["GET", "/upload/vjson/v1/setup?database=other", undefined],
    ["POST", "/upload/vjson/v1/setup?database=other", SETUP],
    ["POST", "/upload/vjson/v1/data?database=other", { data: [] }],
    ["POST", "/upload/vjson/v1/commands?database=other", { commands: [] }],
    ["DELETE", "/upload/vjson/v1/dev/timeseriesdata?database=other", undefined],
    ["GET", "/upload/vjson/v1/dev/recreate?database=other", undefined],
    ["GET", "/v1/databases/other/tables", undefined],
    ["GET", "/v1/databases/other/tables/t/tags", undefined],
    ["GET", "/v1/databases/other/tables/t/tags/c/values", undefined],
    ["POST", "/v1/grafana/query", QUERY],
  ])("%s %s refuses a token naming another database", async (method, path, body) => {
    resolveToken.mockResolvedValueOnce(
      createTestToken(["database:read", "database:write", "database:reset"], [DATABASE]),
    );
    const res = await request(method, path, body);
    expect(res.status).toBe(403);
    expect((await res.json()).message).toBe('Token lacks database "other"');
  });
});

// `createRouter` carries the `defaultHook` itself, so validation answers should survive any
// mounting chain; this pins that end to end through the real app's two-level mount, which no
// route test touches — they mount their router straight under `createBaseApp`, skipping the index.
describe("validation through the mounted chain", () => {
  test("an invalid vJSON body is a problem document", async () => {
    resolveToken.mockResolvedValueOnce(createTestToken(["database:write"], [DATABASE]));
    // Not `probe`: this one has to get past auth. "{}" has neither member `SetupSchema` requires.
    const res = await app.request("/upload/vjson/v1/setup", {
      method: "POST",
      headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("Content-Type")).toBe("application/problem+json");
    expect((await res.json()).errors).toHaveLength(2);
  });
});

const PREFIX = "http://host/datahub";

// The old location of the dev endpoints. It answers before auth on purpose — a redirect discloses
// nothing, and the client repeats the request with its credential at the new path.
describe("deprecated /dev redirect", () => {
  test.each([
    ["DELETE", "/dev/timeseriesdata"],
    ["GET", "/dev/recreate"],
  ])("%s %s redirects under the vjson base", async (method, path) => {
    const res = await probe(method, path);
    // 308, not 301/302: those let a client turn the DELETE into a GET.
    expect(res.status).toBe(308);
    expect(new URL(res.headers.get("Location")!, PREFIX + path).href).toBe(
      `${PREFIX}/upload/vjson/v1${path}`,
    );
  });

  test("keeps the query string", async () => {
    const res = await probe("GET", "/dev/recreate?database=b");
    expect(res.status).toBe(308);
    expect(new URL(res.headers.get("Location")!, `${PREFIX}/dev/recreate?database=b`).href).toBe(
      `${PREFIX}/upload/vjson/v1/dev/recreate?database=b`,
    );
  });

  // Only the two endpoints that ever existed redirect; /dev/dashboards is in the vJSON spec
  // but was never implemented here — a 308 to a 401 would read as a credential problem.
  test("unknown dev paths are not redirected", async () => {
    const res = await probe("DELETE", "/dev/dashboards");
    expect(res.status).toBe(404);
  });
});
