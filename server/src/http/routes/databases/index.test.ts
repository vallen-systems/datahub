import { describe, expect, test, vi, beforeEach } from "vitest";
import { encodeCursor } from "#cursor.ts";
import {
  ColumnKindError,
  DuplicateDatabaseError,
  IncompatibleAggregateFnError,
  QueryTimeoutError,
  UnavailableError,
  UnknownColumnError,
  UnknownDatabaseError,
  UnknownTableError,
} from "#errors.ts";
import { createBaseApp } from "#http/factory.ts";
import { AUTH_HEADER, createTestToken, SILENT_LOGGER } from "#http/test-utils/index.ts";
import type { ReadRow } from "#storage/index.ts";
import { tag } from "#test-utils.ts";
import type {
  AttributeName,
  ColumnName,
  DatabaseName,
  EpochMicroseconds,
  Milliseconds,
  Table,
  TableName,
} from "#types.ts";
import { createDatabasesRoute, type DatabasesPort } from "./index.ts";

const ADMIN_TOKEN = createTestToken(["admin"], "*");
const DATABASE = "plant-a" as DatabaseName;
const OTHER = "plant-b" as DatabaseName;

const mockStorage: DatabasesPort = {
  listDatabases: vi.fn<DatabasesPort["listDatabases"]>(),
  createDatabase: vi.fn<DatabasesPort["createDatabase"]>(),
  deleteDatabase: vi.fn<DatabasesPort["deleteDatabase"]>(),
  deleteTable: vi.fn<DatabasesPort["deleteTable"]>(),
  getTable: vi.fn<DatabasesPort["getTable"]>(),
  listTables: vi.fn<DatabasesPort["listTables"]>(),
  listTagValues: vi.fn<DatabasesPort["listTagValues"]>(),
  read: vi.fn<DatabasesPort["read"]>(),
  resolveToken: vi.fn<DatabasesPort["resolveToken"]>(),
};

const app = createBaseApp(SILENT_LOGGER).route("/", createDatabasesRoute(mockStorage));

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

// What a guard enforces is tested in middleware/auth.test.ts; here, which permission each operation takes.
test.each([
  ["POST", "/"],
  ["DELETE", `/${DATABASE}`],
  ["DELETE", `/${DATABASE}/tables/sensors`],
])("refuses %s %s to a reader", async (method, path) => {
  vi.mocked(mockStorage.resolveToken).mockResolvedValue(createTestToken(["database:read"], "*"));
  const res = await json(method, path, { name: "plant-c" });
  expect(res.status).toBe(403);
  expect(mockStorage.createDatabase).not.toHaveBeenCalled();
  expect(mockStorage.deleteDatabase).not.toHaveBeenCalled();
  expect(mockStorage.deleteTable).not.toHaveBeenCalled();
});

// generateToken can't mint an admin off `*`, but storage could hold one: the handler checks too.
test("refuses DELETE to an admin on another database", async () => {
  vi.mocked(mockStorage.resolveToken).mockResolvedValue(createTestToken(["admin"], [OTHER]));
  const res = await json("DELETE", `/${DATABASE}`);
  expect(res.status).toBe(403);
  expect(mockStorage.deleteDatabase).not.toHaveBeenCalled();
});

describe("GET /", () => {
  const createdAt = Temporal.Instant.from("2025-01-01T00:00:00.000123Z");

  test("returns a page of the token's databases", async () => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValue(
      createTestToken(["database:read"], [DATABASE, OTHER]),
    );
    vi.mocked(mockStorage.listDatabases).mockResolvedValue({
      items: [
        { name: DATABASE, createdAt },
        { name: OTHER, createdAt },
      ],
      nextCursor: encodeCursor(OTHER),
    });
    const cursor = encodeCursor("a");
    const res = await app.request(`/?limit=2&cursor=${cursor}`, { headers: AUTH_HEADER });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      items: [
        { name: "plant-a", createdAt: "2025-01-01T00:00:00.000123Z" },
        { name: "plant-b", createdAt: "2025-01-01T00:00:00.000123Z" },
      ],
      nextCursor: encodeCursor(OTHER),
    });
    expect(mockStorage.listDatabases).toHaveBeenCalledWith([DATABASE, OTHER], {
      limit: 2,
      cursor,
    });
  });
});

describe("GET /:database/tables", () => {
  test("returns the tables with their public fields only", async () => {
    const table: Table = {
      name: "sensors" as TableName,
      title: "Sensors",
      properties: ["indoor"],
      columns: [
        tag("site"),
        {
          kind: "field",
          name: "min(TEMP)" as ColumnName,
          type: "float32",
          unit: "°C",
          description: "Temperature",
          preAggregateFn: "min",
          attribute: "TEMP" as AttributeName,
        },
      ],
    };
    vi.mocked(mockStorage.listTables).mockResolvedValue({ items: [table] });

    const res = await app.request(`/${DATABASE}/tables?limit=1`, { headers: AUTH_HEADER });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      items: [
        {
          name: "sensors",
          title: "Sensors",
          columns: [
            { kind: "tag", name: "site", type: "string" },
            {
              kind: "field",
              name: "min(TEMP)",
              type: "float32",
              unit: "°C",
              description: "Temperature",
              preAggregateFn: "min",
            },
          ],
        },
      ],
    });
    expect(mockStorage.listTables).toHaveBeenCalledWith(DATABASE, { limit: 1 });
  });
});

describe("GET /:database/tables/:table", () => {
  const path = `/${DATABASE}/tables/sensors`;

  test("returns the table with its columns, without properties", async () => {
    const table: Table = {
      name: "sensors" as TableName,
      title: "Sensors",
      properties: ["indoor"],
      columns: [tag("site")],
    };
    vi.mocked(mockStorage.getTable).mockResolvedValue(table);

    const res = await app.request(path, { headers: AUTH_HEADER });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      name: "sensors",
      title: "Sensors",
      columns: [{ kind: "tag", name: "site", type: "string" }],
    });
    expect(mockStorage.getTable).toHaveBeenCalledWith(DATABASE, "sensors");
  });

  test.each([new UnknownDatabaseError(DATABASE), new UnknownTableError("sensors")])(
    "returns 404 for %s",
    async (err) => {
      vi.mocked(mockStorage.getTable).mockRejectedValue(err);
      const res = await app.request(path, { headers: AUTH_HEADER });
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ message: err.message });
    },
  );
});

describe("GET /:database/tables/:table/tags/:tag/values", () => {
  const path = `/${DATABASE}/tables/sensors/tags/sensor/values`;

  test("returns a page of the tag's values", async () => {
    const nextCursor = encodeCursor("s2");
    vi.mocked(mockStorage.listTagValues).mockResolvedValue({ items: ["s10", "s2"], nextCursor });

    const res = await app.request(`${path}?limit=2`, { headers: AUTH_HEADER });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: ["s10", "s2"], nextCursor });
    expect(mockStorage.listTagValues).toHaveBeenCalledWith(DATABASE, "sensors", "sensor", {
      limit: 2,
    });
  });

  test.each([
    new UnknownDatabaseError(DATABASE),
    new UnknownTableError("sensors"),
    new UnknownColumnError("sensors", "sensor"),
    new ColumnKindError("sensors", "sensor", "tag"),
  ])("returns 404 for %s", async (err) => {
    vi.mocked(mockStorage.listTagValues).mockRejectedValue(err);
    const res = await app.request(path, { headers: AUTH_HEADER });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ message: err.message });
  });
});

/** Rows as `Storage.read` streams them, then `end`: close, an error, or open (never ends). */
function rowsOf(batches: ReadRow[][] = [], end: "close" | "open" | Error = "close") {
  const cancel = vi.fn<() => void>();
  const rows = new ReadableStream<ReadRow[]>(
    {
      start(ctrl) {
        for (const batch of batches) ctrl.enqueue(batch);
        if (end === "close") ctrl.close();
        else if (end instanceof Error) ctrl.error(end);
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  return { rows, cancel };
}

describe("GET /:database/tables/:table/data", () => {
  const path = `/${DATABASE}/tables/sensors/data`;
  const range = "from=2020-01-01T00:00:00Z&to=2020-01-02T00:00:00Z";

  test.each([
    ["json", "", "application/json"],
    ["csv", "&format=csv", "text/csv; charset=utf-8; header=present"],
  ])("HEAD (%s) probes the read and sends the content type", async (_, format, type) => {
    vi.mocked(mockStorage.read).mockResolvedValue({ columns: [], rows: rowsOf().rows });
    const res = await app.request(`${path}?${range}${format}`, {
      method: "HEAD",
      headers: AUTH_HEADER,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(type);
    expect(await res.text()).toBe("");
    expect(vi.mocked(mockStorage.read).mock.calls[0]?.[1]).toMatchObject({ probe: true });
  });

  test.each([
    ["json", "", "application/json", "[]"],
    ["csv", "&format=csv", "text/csv; charset=utf-8; header=present", "time\n"],
  ])(
    "GET (%s) of no rows sends its content type and an empty result",
    async (_, format, type, body) => {
      vi.mocked(mockStorage.read).mockResolvedValue({ columns: [], rows: rowsOf().rows });
      const res = await app.request(`${path}?${range}${format}`, { headers: AUTH_HEADER });
      expect(res.headers.get("content-type")).toBe(type);
      expect(await res.text()).toBe(body);
    },
  );

  test.each([
    `${range}&format=xml`,
    "from=2020-01-02T00:00:00Z&to=2020-01-02T00:00:00Z",
    "from=2020-01-01T00:00:00+01:00&to=2020-01-02T00:00:00Z", // unencoded + reads as a space
    `${range}&select=`,
    `${range}&select=A,B&select=A`,
    `${range}&interval=1h`,
    `${range}&interval=1h&select=A`,
    `${range}&interval=1h&select=foo(A)`,
    `${range}&interval=1h&select=max()`,
    `${range}&interval=1w&select=max(A)`,
    `${range}&interval=100000s&select=max(A)`,
  ])("returns 400 for %s", async (query) => {
    const res = await app.request(`${path}?${query}`, { headers: AUTH_HEADER });
    expect(res.status).toBe(400);
    expect(mockStorage.read).not.toHaveBeenCalled();
  });

  test.each([
    [new UnknownDatabaseError(DATABASE), 404],
    [new UnknownTableError("sensors"), 404],
    [new UnknownColumnError("sensors", "x"), 422],
    [new ColumnKindError("sensors", "site", "field"), 422],
    [new IncompatibleAggregateFnError("avg", "max"), 422],
    // Before the 200: `read` resolves after the first batch.
    [new UnavailableError(), 503],
    [new QueryTimeoutError(60_000 as Milliseconds), 504],
  ])("returns %s as %i", async (err, status) => {
    vi.mocked(mockStorage.read).mockRejectedValue(err);
    const res = await app.request(`${path}?${range}`, { headers: AUTH_HEADER });
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ message: err.message });
  });

  test("passes `select` entries in request order, the timeout and the request's signal", async () => {
    vi.mocked(mockStorage.read).mockResolvedValue({ columns: [], rows: rowsOf().rows });
    await app.request(`${path}?${range}&select=b,a&select=c`, { headers: AUTH_HEADER });
    expect(mockStorage.read).toHaveBeenCalledWith(
      expect.objectContaining({ select: ["b", "a", "c"] }),
      { timeout: 120_000, signal: expect.any(AbortSignal), probe: false },
    );
  });

  test("passes `interval` as µs and each entry as its outermost call", async () => {
    vi.mocked(mockStorage.read).mockResolvedValue({ columns: [], rows: rowsOf().rows });
    await app.request(`${path}?${range}&interval=2h&select=max(max(A)),count(B)`, {
      headers: AUTH_HEADER,
    });
    expect(mockStorage.read).toHaveBeenCalledWith(
      expect.objectContaining({
        interval: 7_200_000_000,
        select: [
          { fn: "max", column: "max(A)" },
          { fn: "count", column: "B" },
        ],
      }),
      expect.anything(),
    );
  });

  test.each([
    ["json", "", (body: string) => JSON.parse(body).length],
    // Less the header and the empty string after the last line break.
    ["csv", "&format=csv", (body: string) => body.split("\n").length - 2],
  ])("rows beyond one chunk all arrive (%s)", async (_, format, count) => {
    const batch = Array.from({ length: 3_000 }, (_, i): ReadRow => [i as EpochMicroseconds]);
    const { rows } = rowsOf([batch.slice(0, 1_000), batch.slice(1_000)]);
    vi.mocked(mockStorage.read).mockResolvedValue({ columns: [], rows });
    const res = await app.request(`${path}?${range}${format}`, { headers: AUTH_HEADER });
    expect(count(await res.text())).toBe(3_000);
  });

  test("an encoder that fails cuts the response short and cancels the rows", async () => {
    // A value without a column: the CSV encoder throws on it.
    const { rows, cancel } = rowsOf([[[0 as EpochMicroseconds, 1]]], "open");
    vi.mocked(mockStorage.read).mockResolvedValue({ columns: [], rows });
    const res = await app.request(`${path}?${range}&format=csv`, { headers: AUTH_HEADER });
    await expect(res.text()).rejects.toThrow();
    expect(cancel).toHaveBeenCalled();
  });

  test("a failed read cuts the response short", async () => {
    const { rows } = rowsOf([[[0 as EpochMicroseconds]]], new Error("boom"));
    vi.mocked(mockStorage.read).mockResolvedValue({ columns: [], rows });
    const res = await app.request(`${path}?${range}`, { headers: AUTH_HEADER });
    expect(res.status).toBe(200);
    await expect(res.text()).rejects.toThrow("boom");
  });

  test("cancelling the response cancels the rows", async () => {
    const { rows, cancel } = rowsOf([], "open");
    vi.mocked(mockStorage.read).mockResolvedValue({ columns: [], rows });
    const res = await app.request(`${path}?${range}`, { headers: AUTH_HEADER });
    await res.body!.cancel();
    // Through the pipes, a few ticks later.
    await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
  });
});

describe("POST /", () => {
  test("creates database and returns 201", async () => {
    const createdAt = Temporal.Instant.from("2025-01-01T00:00:00Z");
    vi.mocked(mockStorage.createDatabase).mockResolvedValue({ name: DATABASE, createdAt });

    const res = await json("POST", "/", { name: "plant-a" });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ name: "plant-a", createdAt: "2025-01-01T00:00:00Z" });
    expect(mockStorage.createDatabase).toHaveBeenCalledWith("plant-a");
  });

  test("returns 409 for a name in use", async () => {
    vi.mocked(mockStorage.createDatabase).mockRejectedValueOnce(
      new DuplicateDatabaseError(DATABASE),
    );
    const res = await json("POST", "/", { name: "plant-a" });
    expect(res.status).toBe(409);
    expect((await res.json()).message).toMatch(/Duplicate database/);
  });

  test.each(["", "a b", "a/b", "a".repeat(65)])("rejects the name %j", async (name) => {
    const res = await json("POST", "/", { name });
    expect(res.status).toBe(400);
    expect(mockStorage.createDatabase).not.toHaveBeenCalled();
  });
});

describe("DELETE /:name", () => {
  test("deletes database", async () => {
    const res = await app.request(`/${DATABASE}`, {
      method: "DELETE",
      headers: AUTH_HEADER,
    });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(mockStorage.deleteDatabase).toHaveBeenCalledWith(DATABASE);
  });

  test("returns 404 for an unknown database", async () => {
    vi.mocked(mockStorage.deleteDatabase).mockRejectedValueOnce(new UnknownDatabaseError(DATABASE));
    const res = await app.request(`/${DATABASE}`, {
      method: "DELETE",
      headers: AUTH_HEADER,
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({
      message: `Unknown database: ${DATABASE}`,
    });
  });

  test("rejects a name outside the rule", async () => {
    const res = await app.request("/plant%20a", {
      method: "DELETE",
      headers: AUTH_HEADER,
    });
    expect(res.status).toBe(400);
    expect(mockStorage.deleteDatabase).not.toHaveBeenCalled();
  });
});

describe("DELETE /:database/tables/:table", () => {
  const path = `/${DATABASE}/tables/sensors`;

  test("deletes the table", async () => {
    const res = await app.request(path, { method: "DELETE", headers: AUTH_HEADER });
    expect(res.status).toBe(204);
    expect(mockStorage.deleteTable).toHaveBeenCalledWith(DATABASE, "sensors");
  });

  test.each([
    [new UnknownTableError("sensors"), "Unknown table: sensors"],
    [new UnknownDatabaseError(DATABASE), `Unknown database: ${DATABASE}`],
  ])("returns 404 for %s", async (err, message) => {
    vi.mocked(mockStorage.deleteTable).mockRejectedValue(err);
    const res = await app.request(path, { method: "DELETE", headers: AUTH_HEADER });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ message });
  });
});
