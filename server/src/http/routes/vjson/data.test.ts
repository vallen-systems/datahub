import { describe, expect, test, vi, beforeEach } from "vitest";
import { UnknownDatabaseError } from "#errors.ts";
import { createBaseApp } from "#http/factory.ts";
import { AUTH_HEADER, createTestToken, fakeWrite, SILENT_LOGGER } from "#http/test-utils/index.ts";
import type { Schema } from "#storage/index.ts";
import { field, tag } from "#test-utils.ts";
import type { Column, Table, TableName, DatabaseName } from "#types.ts";
import { createDataRoute, type DataPort } from "./data.ts";

const DATABASE = "plant-a" as DatabaseName;
const TOKEN = createTestToken(["database:write"], [DATABASE]);
const TS1 = "2020-01-01T12:00:00Z";
const TS2 = "2020-01-01T12:01:00Z";
const US1 = Date.parse(TS1) * 1000;
const US2 = Date.parse(TS2) * 1000;

const tableOf = (...columns: Column[]): Table => ({
  name: "sensors" as TableName,
  title: "sensors",
  columns,
});

/** Every table any test writes to, with the given columns. */
const schemaOf = (...columns: Column[]): Schema => ({
  tables: ["sensors", "power", "0"].map((name) => ({
    ...tableOf(...columns),
    name: name as TableName,
  })),
  attributes: [],
});

let fake = fakeWrite([]);

const mockStorage: DataPort = {
  resolveToken: vi.fn<DataPort["resolveToken"]>(),
  write: (...args) => fake.write(...args),
};

const app = createBaseApp(SILENT_LOGGER).route("/", createDataRoute(mockStorage));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(mockStorage.resolveToken).mockResolvedValue(TOKEN);
  fake = fakeWrite([schemaOf(field("A"))]);
});

const postData = (body: unknown, search = "") =>
  app.request(`/${search}`, {
    method: "POST",
    headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

describe("POST /", () => {
  test("transposes rows into a batch named by the table's columns", async () => {
    fake.schemas = [schemaOf(field("A"), field("B"))];
    await postData({
      data: [
        ["sensors", TS1, 21.5, 67],
        ["sensors", TS2, 22.0, null],
      ],
    });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.database).toBe(DATABASE);
    expect(fake.batches()).toEqual([
      { table: "sensors", time: [US1, US2], fields: { A: [21.5, 22.0], B: [67, null] } },
    ]);
  });

  test("one batch and one result per vc, in one call", async () => {
    fake.addedRows = new Map([
      ["sensors" as TableName, 7],
      ["power" as TableName, 0],
    ]);
    const res = await postData({
      data: [
        ["sensors", TS1, 21.5],
        ["power", TS1, 3.3],
        ["sensors", TS2, 22.0],
      ],
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ sensors: { success: 7 }, power: { success: 0 } });
    expect(fake.calls).toHaveLength(1);
    expect(fake.batches().map((b) => b.table)).toEqual(["sensors", "power"]);
  });

  test("integer vc id reaches storage as text", async () => {
    fake.addedRows = new Map([["0" as TableName, 7]]);
    const res = await postData({ data: [[0, TS1, 21.5]] });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ "0": { success: 7 } });
    expect(fake.batches()[0]!.table).toBe("0");
  });

  // The `0` guards against a falsy check dropping a real value.
  test("a tag column's slot names each row's tag set, a null leaving it out", async () => {
    fake.schemas = [schemaOf(field("A"), tag("CHAN"), field("B"))];
    await postData({
      data: [
        ["sensors", TS1, 1, 1, 2],
        ["sensors", TS1, 2, 0, null],
        ["sensors", TS2, 3, null, 4],
      ],
    });
    const batch = fake.batches()[0]!;
    expect(batch.fields).toEqual({ A: [1, 2, 3], B: [2, null, 4] });
    expect(batch.tags).toEqual([{ CHAN: "1" }, { CHAN: "0" }, {}]);
  });

  test("?database= picks one of the token's databases", async () => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValue(
      createTestToken(["database:write"], [DATABASE, "b"]),
    );
    expect((await postData({ data: [["sensors", TS1, 21.5]] }, "?database=b")).status).toBe(201);
    expect(fake.calls[0]!.database).toBe("b");
    expect((await postData({ data: [] }, "?database=_x")).status).toBe(400);
  });

  test("a database deleted mid-request fails the whole request", async () => {
    fake.error = new UnknownDatabaseError(DATABASE);
    const res = await postData({ data: [["sensors", TS1, 21.5]] });
    expect(res.status).toBe(404);
  });

  test("row width mismatch returns per-channel error and stores nothing", async () => {
    fake.schemas = [schemaOf(field("A"), field("B"), field("C"))];
    const res = await postData({
      data: [
        ["sensors", TS1, 21.5, 67, 1.0],
        ["sensors", TS2, 22.0],
      ],
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      sensors: { error: 'virtual channel "sensors" takes 3 values per data row, but a row has 1' },
    });
    expect(fake.batches()).toEqual([]);
  });

  test("a channel exceeding its tag set limit gets an error with its stored row count", async () => {
    fake.addedRows = new Map([
      ["power" as TableName, 1],
      ["sensors" as TableName, 0],
    ]);
    fake.wouldExceedTagSetLimit = new Set(["sensors" as TableName]);
    const res = await postData({
      data: [
        ["sensors", TS1, 21.5],
        ["power", TS1, 1],
      ],
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      sensors: {
        error:
          'virtual channel "sensors" would exceed its limit of 1000 tag sets; ' +
          "stored 0 rows under its existing tag sets",
      },
      power: { success: 1 },
    });
  });

  test("empty data array returns empty result", async () => {
    const res = await postData({ data: [] });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({});
  });

  // ERROR would promise duplicate detection the write doesn't do.
  test.each([null, "ERROR"])("conflict %j rejected", async (conflict) => {
    const res = await postData({ conflict, data: [["sensors", TS1, 21.5]] });
    expect(res.status).toBe(400);
    expect(fake.batches()).toEqual([]);
  });

  // A bad timestamp refuses the whole body, not the one channel carrying it.
  test("a bad timestamp returns 400", async () => {
    const res = await postData({
      data: [
        ["sensors", TS1, 21.5],
        ["power", "not a timestamp", 3.3],
      ],
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.errors).toMatchObject([{ field: "data[1][1]" }]);
    expect(fake.calls).toEqual([]);
  });

  test("mixed valid and unknown VCs", async () => {
    fake.addedRows = new Map([["sensors" as TableName, 7]]);
    const res = await postData({
      data: [
        ["sensors", TS1, 21.5],
        ["bad_vc", TS1, 99.0],
      ],
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.sensors).toEqual({ success: 7 });
    expect(body.bad_vc).toEqual({ error: 'Unknown virtual channel "bad_vc"' });
  });
});
