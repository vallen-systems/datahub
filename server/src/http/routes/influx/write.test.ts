import { beforeEach, describe, expect, test, vi } from "vitest";
import { UnavailableError, UnknownDatabaseError } from "#errors.ts";
import { createBaseApp } from "#http/factory.ts";
import {
  AUTH_HEADER,
  compress,
  createTestToken,
  fakeWrite,
  SILENT_LOGGER,
} from "#http/test-utils/index.ts";
import { MAX_COLUMNS, MAX_TABLES, type Schema } from "#storage/index.ts";
import { field, tag } from "#test-utils.ts";
import type { Column, DatabaseName, TableName } from "#types.ts";
import { createInfluxRoute, type InfluxPort } from "./index.ts";

const DATABASE = "plant-a" as DatabaseName;
const V1 = `/write?db=${DATABASE}`;
const V2 = `/api/v2/write?bucket=${DATABASE}&org=ignored`;

/** The schema `write` hands `prepare`. */
let schema: Schema;
let fake = fakeWrite([]);

const mockStorage: InfluxPort = {
  resolveToken: vi.fn<InfluxPort["resolveToken"]>(),
  write: (...args) => fake.write(...args),
};

const app = createBaseApp(SILENT_LOGGER).route("/", createInfluxRoute(mockStorage));

beforeEach(() => {
  vi.clearAllMocks();
  schema = { tables: [], attributes: [] };
  fake = fakeWrite([schema]);
  vi.mocked(mockStorage.resolveToken).mockResolvedValue(
    createTestToken(["database:write"], [DATABASE]),
  );
});

const post = (path: string, body: BodyInit, headers: Record<string, string> = {}) =>
  app.request(path, { method: "POST", headers: { ...AUTH_HEADER, ...headers }, body });

/** Columns per table once the first call's plan is applied. */
function stored() {
  const { addTables = [], addTableColumns = new Map() } = fake.calls[0]!.plan;
  const tables = new Map<string, Column[]>(
    [...schema.tables, ...addTables].map((t) => [t.name, [...t.columns]]),
  );
  for (const [name, columns] of addTableColumns) tables.get(name)!.push(...columns);
  return tables;
}

describe("write", () => {
  // Sent `mem` first: tables are written in name order.
  test("stores each measurement as a table and answers 204", async () => {
    const res = await post(
      V1,
      "mem free=2u,ok=t 1700000000000001000\ncpu,host=a usage=0.5,count=3i 1700000000000000000",
    );
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(Object.fromEntries(stored())).toEqual({
      cpu: [
        { kind: "tag", name: "host", type: "string" },
        field("usage", "float64"),
        field("count", "int64"),
      ],
      mem: [
        { kind: "field", name: "free", type: "uint64" },
        { kind: "field", name: "ok", type: "bool" },
      ],
    });
    expect(fake.calls.map((c) => c.database)).toEqual([DATABASE]);
    expect(fake.batches()).toEqual([
      {
        table: "mem",
        time: [1_700_000_000_000_001],
        tags: [{}],
        fields: { free: [2], ok: [1] },
      },
      {
        table: "cpu",
        time: [1_700_000_000_000_000],
        tags: [{ host: "a" }],
        fields: { usage: [0.5], count: [3] },
      },
    ]);
  });

  test.for(["toString", "constructor"])("a field named %s is stored", async (name) => {
    expect((await post(V1, `cpu ${name}=1.5 1000`)).status).toBe(204);
    expect(fake.batches()[0]!.fields).toEqual({ [name]: [1.5] });
  });

  test("a line without a timestamp takes the receive time", async () => {
    const now = Date.parse("2026-01-01T00:00:00.123Z");
    vi.useFakeTimers({ now });
    try {
      await post(V1, "cpu usage=1");
    } finally {
      vi.useRealTimers();
    }
    expect(fake.batches()[0]!.time).toEqual([now * 1000]);
  });

  test.for([
    [V1, "n", 1],
    [V1, "u", 1000],
    [V2, "ms", 1_000_000],
  ] as const)("%s precision=%s", async ([path, precision, us]) => {
    expect((await post(`${path}&precision=${precision}`, "cpu usage=1 1000")).status).toBe(204);
    expect(fake.batches()[0]!.time).toEqual([us]);
  });

  test("no database named writes to the token's only one", async () => {
    expect((await post("/write", "cpu v=1")).status).toBe(204);
    expect(fake.calls[0]!.database).toBe(DATABASE);
  });

  test("a gzipped body is written", async () => {
    const res = await post(V1, await compress("cpu v=1", "gzip"), { "Content-Encoding": "gzip" });
    expect(res.status).toBe(204);
    expect(fake.calls).toHaveLength(1);
  });

  // As InfluxDB answers it.
  test.for(["", "\n  \n# note\r\n"])("a body without lines is 204: %j", async (body) => {
    expect((await post(V1, body)).status).toBe(204);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("refused lines", () => {
  test("good lines are stored, the refused ones listed in the 400 per version", async () => {
    const body = "cpu usage=1 1000\ncpu usage=\ncpu usage=2 2000";
    const v1 = await post(V1, body);
    expect(v1.status).toBe(400);
    expect(await v1.json()).toEqual({
      error: 'partial write: line 2: value for field "usage" has unrecognized type',
    });
    expect(fake.batches()[0]!.time).toEqual([1, 2]);

    const v2 = await post(V2, body);
    expect(await v2.json()).toEqual({
      code: "invalid",
      message: 'partial write: line 2: value for field "usage" has unrecognized type',
    });
  });

  test.for([
    ['cpu uptime_format="4:02"', 'field "uptime_format" is a string, not supported'],
    ["cpu,time=x v=1", 'tag key "time" is reserved'],
    ["cpu TIME=1", 'field key "TIME" is reserved'],
    ["job:rate v=1", 'measurement "job:rate" must match /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/'],
    ["cpu,a.b=x v=1", 'tag key "a.b" must match /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/'],
    ["cpu _v=1", 'field key "_v" must match /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/'],
    [`cpu,a=${"x".repeat(2048)} v=1`, "tag set exceeds 2048 bytes"],
    ["cpu,c=x c=1", '"c" is both a tag and a field'],
  ])("%s is refused", async ([line, message]) => {
    const res = await post(V1, `${line} 1000\ncpu ok=1 1000`);
    expect(await res.json()).toEqual({ error: `partial write: line 1: ${message}` });
    expect(fake.batches()).toHaveLength(1);
    expect(Object.keys(fake.batches()[0]!.fields)).toEqual(["ok"]);
  });

  test("a line must match a stored column's kind and type", async () => {
    const host = tag("host");
    schema.tables.push({
      name: "cpu" as TableName,
      columns: [field("temp", "int64"), field("f32", "float32"), host],
    });
    const res = await post(
      V1,
      "cpu,new=a temp=1 1000\ncpu f32=1 2000\ncpu host=1 3000\ncpu,temp=x v=1 4000\ncpu w=2 5000",
    );
    expect(await res.json()).toEqual({
      error:
        'partial write: line 1: field "temp" is float64, stored as int64; ' +
        'line 2: field "f32" is float64, stored as float32; ' +
        'line 3: "host" is a tag, not a field; ' +
        'line 4: "temp" is a field, not a tag',
    });
    expect(fake.batches()[0]!.time).toEqual([5]);
    // The refused lines' `new` and `v` were never created.
    expect(
      stored()
        .get("cpu")!
        .map((c) => c.name),
    ).toEqual(["temp", "f32", "host", "w"]);
  });

  test("the first line naming a column decides its kind and type", async () => {
    const res = await post(V1, "cpu,a=x v=1 1000\ncpu a=1,b=2 2000\ncpu v=1i 3000");
    expect(await res.json()).toEqual({
      error:
        'partial write: line 2: "a" is a tag, not a field; ' +
        'line 3: field "v" is int64, stored as float64',
    });
    // The refused line's `b` was never created.
    expect(stored().get("cpu")).toEqual([tag("a"), field("v", "float64")]);
  });

  test("a column another writer added as another type refuses its lines once", async () => {
    const cpu = {
      name: "cpu" as TableName,
      columns: [field("v", "float64")],
    };
    const widened = { ...cpu, columns: [...cpu.columns, field("w", "int64")] };
    fake.schemas = [
      { tables: [cpu], attributes: [] },
      { tables: [widened], attributes: [] },
    ];
    const res = await post(V1, "cpu v=1,w=1 1000\ncpu v=2 2000\ncpu w=3 3000");
    expect(await res.json()).toEqual({
      error:
        'partial write: line 1: field "w" is float64, stored as int64; ' +
        'line 3: field "w" is float64, stored as int64',
    });
    expect(fake.calls[0]!.plan.addTableColumns).toEqual(new Map());
    expect(fake.batches()).toEqual([{ table: "cpu", time: [2], tags: [{}], fields: { v: [2] } }]);
  });

  test("a measurement exceeding its tag set limit comes before the ten listed lines", async () => {
    fake.wouldExceedTagSetLimit = new Set(["cpu" as TableName]);
    const res = await post(V1, ["cpu,pid=1 v=1 1000", ...Array(11).fill("bad")].join("\n"));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(
      /^partial write: measurement "cpu": new tag sets refused, would exceed its limit of 1000 tag sets; line 2: [^;]*;( line \d+: [^;]*;){8} line 11: [^;]*; 1 more lines refused$/,
    );
  });

  test("lines that would exceed the table or column limit are refused, the others stored", async () => {
    const tables = Array.from({ length: MAX_TABLES - 1 }, (_, i) => ({
      name: `t${i}` as TableName,
      columns: [] as Column[],
    }));
    tables[0]!.columns = Array.from({ length: MAX_COLUMNS - 1 }, (_, i) => field(`f${i}`));
    fake.schemas = [{ tables, attributes: [] }];
    const res = await post(
      V1,
      ["new1 v=1 1000", "new2 v=1 1000", "t0 a=1 1000", "t0 b=1 1000", "t0 a=2 2000"].join("\n"),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error:
        `partial write: line 2: measurement "new2" would exceed the database's limit of 1000 tables; ` +
        'line 4: measurement "t0" would exceed its limit of 256 columns',
    });
    expect(fake.batches().map((b) => [b.table, b.time])).toEqual([
      ["new1", [1]],
      ["t0", [1, 2]],
    ]);
  });

  test("the 400 lists the first ten, counts the rest and says where reading stopped", async () => {
    const res = await post(V1, Array.from({ length: 150 }, () => "bad").join("\n"));
    expect((await res.json()).error).toMatch(
      /^partial write: line 1: .*; line 10: [^;]*; 90 more lines refused; stopped reading after line 100$/,
    );
  });
});

describe("errors", () => {
  test("a missing token is 401 in the version's body", async () => {
    const res = await app.request(V1, { method: "POST", body: "cpu v=1" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Missing token" });
  });

  test.for([
    ["/write?db=other", [DATABASE], 'Token lacks database "other"'],
    ["/write", "*", "Token must name exactly one database"],
  ] as const)("%s with a token naming %j is 403", async ([path, databases, error]) => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValue(
      createTestToken(["database:write"], databases === "*" ? "*" : [...databases]),
    );
    const res = await post(path, "cpu v=1");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error });
  });

  test("an unknown database is 404 logged at info, never 'database not found'", async () => {
    const info = vi.spyOn(SILENT_LOGGER, "info");
    fake.error = new UnknownDatabaseError("plant-a");
    const res = await post(V1, "cpu v=1");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'unknown database "plant-a"' });
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ status: 404 }), "request");
  });

  test.for([
    [V1, { error: "temporarily unavailable" }],
    [V2, { code: "unavailable", message: "temporarily unavailable" }],
  ] as const)("unavailable storage at %s is 503", async ([path, body]) => {
    fake.error = new UnavailableError();
    const res = await post(path, "cpu v=1");
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(await res.json()).toEqual(body);
  });

  test("an invalid precision is 400", async () => {
    const res = await post(`${V2}&precision=n`, "cpu v=1");
    expect(res.status).toBe(400);
    expect((await res.json()).message).toMatch(/^precision: /);
  });

  test("invalid UTF-8 is 400", async () => {
    const res = await post(V1, new Uint8Array([0x63, 0xff, 0x20, 0x76, 0x3d, 0x31]));
    expect(res.status).toBe(400);
    expect(Object.keys(await res.json())).toEqual(["error"]);
    expect(fake.calls).toEqual([]);
  });
});

describe("ping", () => {
  test.for(["GET", "HEAD"])("%s answers 204, no token needed", async (method) => {
    expect((await app.request("/ping", { method })).status).toBe(204);
  });
});
