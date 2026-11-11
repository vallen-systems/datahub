import pino from "pino";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { hashToken, type Token, type TokenName } from "#auth.ts";
import { createBaseApp } from "#http/factory.ts";
import type { RequestedDatabaseName } from "#http/name.schema.ts";
import type { DatabaseName } from "#types.ts";
import { auth, requireDatabase, type AuthPort } from "./auth.ts";

// Captured, not silent: the audit tests read the completion lines.
const lines: Record<string, unknown>[] = [];
const logger = pino({ level: "trace" }, { write: (line) => void lines.push(JSON.parse(line)) });

const DATABASE = "plant-a" as DatabaseName;

const ONE_DATABASE_TOKEN: Token = {
  databases: [DATABASE],
  name: "device" as TokenName,
  createdAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
  permissions: ["database:write"],
  prefix: "dh_test0",
};

const ALL_DATABASES_TOKEN: Token = {
  databases: "*",
  name: "grafana" as TokenName,
  createdAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
  permissions: ["database:read"],
  prefix: "dh_test1",
};

const mockStorage: AuthPort = {
  resolveToken: vi.fn<AuthPort["resolveToken"]>(),
};

const app = createBaseApp(logger)
  .get("/upload", auth(mockStorage, "database:write", { legacyHeader: "UPLOAD-API-KEY" }), (c) =>
    c.json({ tokenName: c.var.token.name, database: requireDatabase(c) }),
  )
  .get("/query", auth(mockStorage, "database:read"), (c) => {
    const requested = c.req.query("database") as RequestedDatabaseName | undefined;
    return c.json({
      tokenName: c.var.token.name,
      database: requireDatabase(c, requested),
    });
  })
  .get("/any", auth(mockStorage), (c) => c.json({ tokenName: c.var.token.name }))
  .get("/influx", auth(mockStorage, undefined, { schemes: ["Bearer", "Token", "Basic"] }), (c) =>
    c.json({ tokenName: c.var.token.name }),
  );

beforeEach(() => {
  lines.length = 0;
  vi.clearAllMocks();
  vi.mocked(mockStorage.resolveToken).mockResolvedValue(ONE_DATABASE_TOKEN);
});

// Every authenticated request's completion line names its token.
describe("audit", () => {
  test("a served request's line carries the token's name", async () => {
    await app.request("/any", { headers: { Authorization: "Bearer test-token" } });
    expect(lines[0]).toMatchObject({ status: 200, tokenName: "device" });
  });

  // Assigned before the permission check.
  test("a 403 attempt is still attributed", async () => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValue({
      ...ONE_DATABASE_TOKEN,
      permissions: [],
    });
    await app.request("/upload", { headers: { Authorization: "Bearer test-token" } });
    expect(lines[0]).toMatchObject({ status: 403, tokenName: "device" });
  });

  // Only the raw token is in hand, and it must never reach a line.
  test("a 401 line names no token", async () => {
    const res = await app.request("/any");
    expect(res.status).toBe(401);
    expect(lines[0]).toMatchObject({ status: 401 });
    expect(lines[0]!.tokenName).toBeUndefined();
  });
});

describe("401", () => {
  test("missing header returns 401 with WWW-Authenticate: Bearer", async () => {
    const res = await app.request("/any");
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe("Bearer");
    expect((await res.json()).message).toMatch(/Missing/);
    expect(mockStorage.resolveToken).not.toHaveBeenCalled();
  });

  // Missing and invalid are told apart: the caller already knows which it sent, so no oracle. The
  // distinction that would be one — unknown vs expired — is collapsed in resolveToken's query.
  test("a token that does not resolve reads as invalid, not missing", async () => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValue(null);
    const res = await app.request("/any", { headers: { Authorization: "Bearer nope" } });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe('Bearer error="invalid_token"');
    expect((await res.json()).message).toMatch(/Invalid/);
  });
});

describe("token sources", () => {
  test("Authorization Bearer resolves the token", async () => {
    const res = await app.request("/any", { headers: { Authorization: "Bearer test-token" } });
    expect(res.status).toBe(200);
    expect(mockStorage.resolveToken).toHaveBeenCalledWith(hashToken("test-token"));
  });

  // RFC 7235 declares the auth-scheme token case-insensitive.
  test("the Bearer scheme is matched case-insensitively", async () => {
    const res = await app.request("/any", { headers: { Authorization: "bearer test-token" } });
    expect(res.status).toBe(200);
    expect(mockStorage.resolveToken).toHaveBeenCalledWith(hashToken("test-token"));
  });

  test("legacyHeader mount accepts the raw secret from that header", async () => {
    const res = await app.request("/upload", { headers: { "UPLOAD-API-KEY": "test-token" } });
    expect(res.status).toBe(200);
    expect(mockStorage.resolveToken).toHaveBeenCalledWith(hashToken("test-token"));
  });

  test("mount without legacyHeader ignores UPLOAD-API-KEY", async () => {
    const res = await app.request("/any", { headers: { "UPLOAD-API-KEY": "test-token" } });
    expect(res.status).toBe(401);
    expect(mockStorage.resolveToken).not.toHaveBeenCalled();
  });

  test.each([
    ["Token test-token"],
    ["token test-token"],
    [`Basic ${btoa("any-user:test-token")}`],
    [`Basic ${btoa(":test-token")}`],
  ])("a mount taking Bearer, Token and Basic resolves %s", async (authorization) => {
    const res = await app.request("/influx", { headers: { Authorization: authorization } });
    expect(res.status).toBe(200);
    expect(mockStorage.resolveToken).toHaveBeenCalledWith(hashToken("test-token"));
  });

  test.each([
    ["/influx", `Basic ${btoa("test-token")}`],
    ["/any", "Token test-token"],
  ])("%s refuses %s", async (path, authorization) => {
    const res = await app.request(path, { headers: { Authorization: authorization } });
    expect(res.status).toBe(401);
    expect(mockStorage.resolveToken).not.toHaveBeenCalled();
  });

  test("precedence: Bearer over legacyHeader", async () => {
    await app.request("/upload", {
      headers: { Authorization: "Bearer first", "UPLOAD-API-KEY": "second" },
    });
    expect(mockStorage.resolveToken).toHaveBeenCalledWith(hashToken("first"));
  });
});

describe("permissions", () => {
  // RFC 6750 §3.1: the scope attribute tracks the mount's permission, not a constant.
  test("403s a token lacking the declared permission", async () => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValue({
      ...ONE_DATABASE_TOKEN,
      permissions: ["database:read"],
    });
    const res = await app.request("/upload", { headers: { Authorization: "Bearer test-token" } });
    expect(res.status).toBe(403);
    expect(res.headers.get("WWW-Authenticate")).toBe(
      'Bearer error="insufficient_scope", scope="database:write"',
    );
    expect((await res.json()).message).toMatch(/lacks "database:write"/);
  });

  test("403s an all-databases token lacking the declared permission", async () => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValue({
      ...ALL_DATABASES_TOKEN,
      permissions: [],
    });
    const res = await app.request("/query", { headers: { Authorization: "Bearer test-token" } });
    expect(res.status).toBe(403);
    expect(res.headers.get("WWW-Authenticate")).toBe(
      'Bearer error="insufficient_scope", scope="database:read"',
    );
    expect((await res.json()).message).toMatch(/lacks "database:read"/);
  });

  // auth(storage) is the one mount with neither rule: whoami must stay reachable for a device token
  // and for a token that grants nothing.
  test.each([{ ...ALL_DATABASES_TOKEN, permissions: [] }, ONE_DATABASE_TOKEN])(
    "auth(storage) accepts any valid token: $name",
    async (token) => {
      vi.mocked(mockStorage.resolveToken).mockResolvedValue(token);
      const res = await app.request("/any", { headers: { Authorization: "Bearer test-token" } });
      expect(res.status).toBe(200);
    },
  );
});

// RFC 9111 §3.5 keeps shared caches off Authorization-bearing responses only, so a secret presented in
// the legacy header would look anonymous to them; `private` does not care which header carried it.
// Vary is what stops one private cache holding two database tokens from reusing A's body for B.
describe("cache headers", () => {
  test("the legacyHeader mount varies on both credential headers", async () => {
    const res = await app.request("/upload", { headers: { Authorization: "Bearer test-token" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-cache");
    expect(res.headers.get("Vary")).toBe("Authorization, UPLOAD-API-KEY");
  });

  test("a mount without legacyHeader varies on Authorization alone", async () => {
    const res = await app.request("/any", { headers: { Authorization: "Bearer test-token" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-cache");
    expect(res.headers.get("Vary")).toBe("Authorization");
  });

  // The rejections are set before resolve() runs, so moving the calls below it would regress these
  // two silently: a cacheable 404 or a stored 403 is still a credential-scoped body.
  test("the 401 carries them", async () => {
    const res = await app.request("/any");
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("private, no-cache");
    expect(res.headers.get("Vary")).toBe("Authorization");
  });

  test("a 403 carries them", async () => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValue({
      ...ALL_DATABASES_TOKEN,
      permissions: ["database:write"],
    });
    const res = await app.request("/upload", { headers: { Authorization: "Bearer test-token" } });
    expect(res.status).toBe(403);
    expect(res.headers.get("Cache-Control")).toBe("private, no-cache");
    expect(res.headers.get("Vary")).toBe("Authorization, UPLOAD-API-KEY");
  });
});

// Both fixtures hold the permission their mount asks for, so only the database can reject them.
describe("requireDatabase", () => {
  test("none requested: the token's database", async () => {
    const res = await app.request("/upload", { headers: { Authorization: "Bearer test-token" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tokenName: "device", database: "plant-a" });
  });

  // No challenge: a 403 needs none, and insufficient_scope would invert the too-wide case.
  test("none requested: an all-databases token is refused", async () => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValue({
      ...ALL_DATABASES_TOKEN,
      permissions: ["database:write"],
    });
    const res = await app.request("/upload", { headers: { Authorization: "Bearer test-token" } });
    expect(res.status).toBe(403);
    expect(res.headers.get("WWW-Authenticate")).toBeNull();
    expect((await res.json()).message).toBe("Token must name exactly one database");
  });

  test("requested and held: the requested database", async () => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValue({
      ...ONE_DATABASE_TOKEN,
      permissions: ["database:read"],
    });
    const res = await app.request("/query?database=plant-a", {
      headers: { Authorization: "Bearer test-token" },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).database).toBe("plant-a");
  });

  test("requested and lacked", async () => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValue({
      ...ONE_DATABASE_TOKEN,
      permissions: ["database:read"],
    });
    const res = await app.request("/query?database=plant-b", {
      headers: { Authorization: "Bearer test-token" },
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("WWW-Authenticate")).toBe('Bearer error="insufficient_scope"');
    expect((await res.json()).message).toBe('Token lacks database "plant-b"');
  });
});
