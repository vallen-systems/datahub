import { describe, expect, test, vi, beforeEach } from "vitest";
import { PROVISIONED_TOKEN_NAME, type Token, type TokenName } from "#auth.ts";
import {
  DuplicateTokenError,
  InvalidCursorError,
  UnknownTokenError,
  UnknownDatabaseError,
} from "#errors.ts";
import { createBaseApp } from "#http/factory.ts";
import { MAX_PAGE_LIMIT } from "#http/page.schema.ts";
import { AUTH_HEADER, createTestToken, SILENT_LOGGER } from "#http/test-utils/index.ts";
import type { Cursor, DatabaseName } from "#types.ts";
import type { CreateTokenResponseInput } from "./index.schema.ts";
import { createTokensRoute, type TokensPort } from "./index.ts";

const ADMIN_TOKEN = createTestToken(["admin"], "*");
const DATABASE = "plant-a" as DatabaseName;

const CREATED_AT = Temporal.Instant.from("2025-01-01T00:00:00Z");

const DEVICE_TOKEN: Token = {
  databases: [DATABASE],
  name: "device" as TokenName,
  createdAt: CREATED_AT,
  permissions: ["database:write"],
  prefix: "dh_aaaaa",
};

const GRAFANA_TOKEN: Token = {
  databases: "*",
  name: "grafana-datasource" as TokenName,
  createdAt: CREATED_AT,
  permissions: ["database:read"],
  prefix: "dh_bbbbb",
};

const mockStorage: TokensPort = {
  listTokens: vi.fn<TokensPort["listTokens"]>(),
  createToken: vi.fn<TokensPort["createToken"]>(async ({ token }) => ({
    ...token,
    createdAt: CREATED_AT,
  })),
  deleteToken: vi.fn<TokensPort["deleteToken"]>(),
  resolveToken: vi.fn<TokensPort["resolveToken"]>(),
};

const app = createBaseApp(SILENT_LOGGER).route("/", createTokensRoute(mockStorage));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(mockStorage.resolveToken).mockResolvedValue(ADMIN_TOKEN);
});

const json = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });

// Two guards share this mount — whoami authenticates only, the management routes also demand
// `admin` — so the guard is per route rather than a router-wide `.use()`, and one wiring test does
// not cover the file. A route added without a guard shows up here as a 200.
describe("guards", () => {
  test.each([
    ["GET", "/self"],
    ["GET", "/"],
    ["POST", "/"],
    ["DELETE", "/device"],
  ])("%s %s requires a credential", async (method, path) => {
    const res = await app.request(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: method === "POST" ? "{}" : undefined,
    });
    expect(res.status).toBe(401);
  });

  test("an ordinary token does not reach the management routes", async () => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValue(GRAFANA_TOKEN);
    const res = await app.request("/", { headers: AUTH_HEADER });
    expect(res.status).toBe(403);
    expect(mockStorage.listTokens).not.toHaveBeenCalled();
  });
});

// Also the guard that whoami stays reachable for a device token.
describe("GET /self", () => {
  // Exact shape: a field added to `Token` may not silently join the response. Timestamps are ISO strings, and an unset one is absent rather than `null`.
  test("is the wire shape the response schema declares", async () => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValueOnce({
      ...DEVICE_TOKEN,
      expiresAt: Temporal.Instant.from("2027-06-01T12:00:00Z"),
    });
    const res = await app.request("/self", { headers: AUTH_HEADER });
    expect(await res.json()).toEqual({
      name: "device",
      prefix: "dh_aaaaa",
      permissions: ["database:write"],
      databases: ["plant-a"],
      createdAt: "2025-01-01T00:00:00Z",
      expiresAt: "2027-06-01T12:00:00Z",
    });
  });
});

describe("GET /", () => {
  test("returns a page of serialized tokens, no hash", async () => {
    vi.mocked(mockStorage.listTokens).mockResolvedValue({
      items: [{ ...DEVICE_TOKEN, hash: new Uint8Array(32) } as Token, GRAFANA_TOKEN],
      nextCursor: "next" as Cursor,
    });

    const res = await app.request("/", { headers: AUTH_HEADER });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.nextCursor).toBe("next");
    expect(body.items).toHaveLength(2);
    expect(body.items[0]).toMatchObject({
      databases: ["plant-a"],
      prefix: "dh_aaaaa",
      permissions: ["database:write"],
    });
    expect(body.items[0]).not.toHaveProperty("hash");
    expect(body.items[1].databases).toBe("*");
    expect(mockStorage.listTokens).toHaveBeenCalledWith({ limit: 100 });
  });

  test("passes limit and cursor to storage", async () => {
    vi.mocked(mockStorage.listTokens).mockResolvedValue({ items: [] });
    const res = await app.request("/?limit=5&cursor=abc", { headers: AUTH_HEADER });
    expect(await res.json()).toEqual({ items: [] });
    expect(mockStorage.listTokens).toHaveBeenCalledWith({ limit: 5, cursor: "abc" });
  });

  test.each([
    ["limit", `limit=${MAX_PAGE_LIMIT + 1}`],
    ["cursor", "cursor="],
  ])("?%s out of bounds is a 400", async (field, query) => {
    const res = await app.request(`/?${query}`, { headers: AUTH_HEADER });
    expect(res.status).toBe(400);
    expect((await res.json()).errors[0].field).toBe(field);
    expect(mockStorage.listTokens).not.toHaveBeenCalled();
  });

  test("an invalid cursor is a 400", async () => {
    vi.mocked(mockStorage.listTokens).mockRejectedValue(new InvalidCursorError("abc"));
    const res = await app.request("/?cursor=abc", { headers: AUTH_HEADER });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Invalid cursor: abc");
  });
});

describe("POST /", () => {
  test("creates a token and returns the secret once", async () => {
    const res = await json("POST", "/", {
      databases: ["plant-a", "plant-b"],
      name: "uploader",
      permissions: ["database:write"],
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as CreateTokenResponseInput;
    expect(body).toMatchObject({
      databases: ["plant-a", "plant-b"],
      name: "uploader",
      permissions: ["database:write"],
      createdAt: "2025-01-01T00:00:00Z",
      createdBy: ADMIN_TOKEN.name,
    });
    expect(body.secret).toMatch(/^dh_/);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(body.prefix).toBe(body.secret.slice(0, 8));
    expect(body).not.toHaveProperty("hash");
    expect(mockStorage.createToken).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ token: expect.objectContaining({ createdBy: ADMIN_TOKEN.name }) }),
    );
  });

  test('creates an all-databases token with an explicit "*"', async () => {
    const res = await json("POST", "/", {
      databases: "*",
      name: "grafana",
      permissions: ["database:read"],
    });
    expect(res.status).toBe(201);
    expect((await res.json()).databases).toBe("*");
  });

  test("rejects a token breaking a mint rule", async () => {
    const res = await json("POST", "/", {
      databases: "*",
      name: "bad",
      permissions: ["database:reset"],
    });
    expect(res.status).toBe(400);
    expect((await res.json()).message).toBe('"database:reset" must name its databases, not "*"');
    expect(mockStorage.createToken).not.toHaveBeenCalled();
  });

  test("rejects an unknown database that storage reports", async () => {
    vi.mocked(mockStorage.createToken).mockRejectedValueOnce(new UnknownDatabaseError(DATABASE));
    const res = await json("POST", "/", {
      databases: ["plant-a"],
      name: "uploader",
      permissions: ["database:write"],
    });
    expect(res.status).toBe(422);
    expect((await res.json()).message).toMatch(/Unknown database/);
  });

  test("returns 409 for a name in use", async () => {
    vi.mocked(mockStorage.createToken).mockRejectedValueOnce(new DuplicateTokenError("uploader"));
    const res = await json("POST", "/", {
      databases: ["plant-a"],
      name: "uploader",
      permissions: ["database:write"],
    });
    expect(res.status).toBe(409);
    expect((await res.json()).message).toMatch(/Duplicate token/);
  });

  test('rejects the name "self", which addresses the caller', async () => {
    const res = await json("POST", "/", {
      databases: "*",
      name: "self",
      permissions: ["database:read"],
    });
    expect(res.status).toBe(400);
    expect((await res.json()).errors[0]).toMatchObject({
      field: "name",
      detail: '"self" is reserved for the caller\'s own token',
    });
    expect(mockStorage.createToken).not.toHaveBeenCalled();
  });

  test("rejects a body the schema refuses", async () => {
    const res = await json("POST", "/", {
      databases: "*",
      name: "reader",
      permissions: ["data:raed"],
    });
    expect(res.status).toBe(400);
    expect((await res.json()).errors[0].field).toBe("permissions[0]");
    expect(mockStorage.createToken).not.toHaveBeenCalled();
  });
});

describe("DELETE /:name", () => {
  test("deletes token", async () => {
    const res = await app.request("/device", {
      method: "DELETE",
      headers: AUTH_HEADER,
    });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(mockStorage.deleteToken).toHaveBeenCalledWith("device");
  });

  test("returns 404 for an unknown token", async () => {
    vi.mocked(mockStorage.deleteToken).mockRejectedValueOnce(new UnknownTokenError("device"));
    const res = await app.request("/device", {
      method: "DELETE",
      headers: AUTH_HEADER,
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({
      message: "Unknown token: device",
    });
  });

  test("refuses the provisioned token with 409", async () => {
    const res = await app.request(`/${PROVISIONED_TOKEN_NAME}`, {
      method: "DELETE",
      headers: AUTH_HEADER,
    });
    expect(res.status).toBe(409);
    expect(mockStorage.deleteToken).not.toHaveBeenCalled();
  });
});
