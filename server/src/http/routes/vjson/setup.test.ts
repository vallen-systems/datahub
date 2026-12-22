import { describe, expect, test, vi, beforeEach } from "vitest";
import { createBaseApp } from "#http/factory.ts";
import { AUTH_HEADER, createTestToken, fakeWrite, SILENT_LOGGER } from "#http/test-utils/index.ts";
import { MAX_COLUMNS, MAX_TABLES, type Schema } from "#storage/index.ts";
import { columnFrom } from "#test-utils.ts";
import type { AttributeName, TableName, DatabaseName } from "#types.ts";
import { DELTA_T_COLUMN } from "./constants.ts";
import { SetupReadSchema } from "./setup.schema.ts";
import { createSetupRoute, type SetupPort } from "./setup.ts";

const DATABASE = "plant-a" as DatabaseName;
const TOKEN = createTestToken(["database:write"], [DATABASE]);
const TEMP1 = "TEMP1" as AttributeName;
const DELTA_T = "deltaT" as AttributeName;

const MINIMAL_SETUP = {
  attributes: {
    AbsDateTime: { type: "dateTime" },
    TEMP1: { type: "float32", unit: "°C" },
  },
  virtual_channels: {
    sensors: {
      name: "Temperature sensor",
      attributes: ["AbsDateTime", "TEMP1"],
    },
  },
};

const EMPTY: Schema = { tables: [], attributes: [] };

let fake = fakeWrite([]);

const mockStorage: SetupPort = {
  resolveToken: vi.fn<SetupPort["resolveToken"]>(),
  getSchema: vi.fn<SetupPort["getSchema"]>(),
  write: (...args) => fake.write(...args),
};

const createdAttributes = () => fake.calls[0]?.plan.addAttributes ?? [];
const createdTables = () => fake.calls[0]?.plan.addTables ?? [];

// The route derives its source scope from the key, so every request here carries one.
const app = createBaseApp(SILENT_LOGGER).route("/", createSetupRoute(mockStorage));

const getSetup = () => app.request("/", { headers: AUTH_HEADER });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(mockStorage.resolveToken).mockResolvedValue(TOKEN);
  vi.mocked(mockStorage.getSchema).mockResolvedValue(EMPTY);
  fake = fakeWrite([EMPTY]);
});

/** What GET reads. */
const stored = (schema: Partial<Schema>) =>
  vi.mocked(mockStorage.getSchema).mockResolvedValue({ ...EMPTY, ...schema });

describe("GET /", () => {
  test("empty returns empty attributes and virtual_channels", async () => {
    const res = await getSetup();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ attributes: {}, virtual_channels: {} });
  });

  test("with data synthesizes AbsDateTime and maps fields", async () => {
    stored({
      attributes: [
        {
          name: TEMP1,
          type: "float32",
          unit: "°C",
          description: "Temperature",
          display: { scale: "lin", limits: [0.0, 100.0] },
        },
      ],
      tables: [
        {
          name: "sensors" as TableName,
          title: "Temperature sensor",
          columns: [columnFrom(TEMP1)],
        },
      ],
    });

    const res = await getSetup();
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.attributes.AbsDateTime).toEqual({
      type: "dateTime",
      descr: "Absolute time, ISO8601, UTC zulu zone",
    });
    expect(body.attributes.TEMP1).toEqual({
      type: "float32",
      unit: "°C",
      descr: "Temperature",
      diagramScale: "lin",
      softLimits: [0.0, 100.0],
    });
    expect(body.virtual_channels.sensors).toEqual({
      name: "Temperature sensor",
      attributes: ["AbsDateTime", "TEMP1"],
    });
    expect(SetupReadSchema.safeParse(body).success).toBe(true);
  });

  // The round trip the old minimum broke: stored happily, then served as a document its own
  // schema refused.
  test("an untitled channel of no columns serializes back into a valid setup", async () => {
    stored({ tables: [{ name: "empty" as TableName, columns: [] }] });

    const res = await getSetup();
    const body = await res.json();

    expect(body.virtual_channels.empty).toEqual({ attributes: ["AbsDateTime"] });
    expect(SetupReadSchema.safeParse(body).success).toBe(true);
  });

  test("a stored AbsDateTime does not shadow the canonical attribute", async () => {
    stored({
      attributes: [{ name: "AbsDateTime" as AttributeName, type: "float32", unit: "mine" }],
    });

    const res = await getSetup();
    const body = await res.json();

    expect(body.attributes.AbsDateTime).toEqual({
      type: "dateTime",
      descr: "Absolute time, ISO8601, UTC zulu zone",
    });
  });

  // A pre-aggregation is never a global attribute; nor is `_deltaT`, which has none at all.
  // A client's own `deltaT` is an ordinary attribute beside it.
  test("a column that is not a global attribute appears only inside the channel", async () => {
    stored({
      attributes: [
        { name: TEMP1, type: "float32" },
        { name: DELTA_T, type: "int16", unit: "ms" },
      ],
      tables: [
        {
          name: "stat" as TableName,
          title: "stat",
          columns: [
            columnFrom(TEMP1),
            columnFrom(TEMP1, "min"),
            { ...columnFrom(DELTA_T), type: "int16" },
            DELTA_T_COLUMN,
          ],
        },
      ],
    });

    const res = await getSetup();
    const body = await res.json();

    expect(body.virtual_channels.stat.attributes).toEqual([
      "AbsDateTime",
      "TEMP1",
      "min(TEMP1)",
      "deltaT",
      "deltaT()",
    ]);
    expect(Object.keys(body.attributes)).toEqual(["AbsDateTime", "TEMP1", "deltaT"]);
    expect(SetupReadSchema.safeParse(body).success).toBe(true);
  });
});

describe("POST /", () => {
  const postSetup = (body: unknown) =>
    app.request("/", {
      method: "POST",
      headers: { ...AUTH_HEADER, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  /** `MINIMAL_SETUP`'s attributes, with the entries under test as the only channel. */
  const postChannel = (attributes: string[]) =>
    postSetup({ ...MINIMAL_SETUP, virtual_channels: { stat: { attributes } } });

  test("creates the attributes (AbsDateTime skipped)", async () => {
    await postSetup(MINIMAL_SETUP);
    expect(createdAttributes()).toHaveLength(1);
    const attr = createdAttributes()[0]!;
    expect(fake.calls[0]!.database).toBe(DATABASE);
    expect(attr.name).toBe("TEMP1");
    expect(attr.type).toBe("float32");
    expect(attr.unit).toBe("°C");
  });

  test("creates the tables (AbsDateTime stripped)", async () => {
    await postSetup(MINIMAL_SETUP);
    expect(createdTables()).toHaveLength(1);
    const stream = createdTables()[0]!;
    expect(stream.name).toBe("sensors");
    expect(stream.title).toBe("Temperature sensor");
    expect(stream.columns).toEqual([{ ...columnFrom(TEMP1), unit: "°C" }]);
  });

  // Names disjoint from the document's: a setup is sent once. The last case is one a concurrent
  // writer made while `write` restarted.
  test.each([
    [
      "an attribute",
      [{ ...EMPTY, attributes: [{ name: "OTHER" as AttributeName, type: "float32" }] }],
    ],
    ["a table", [{ ...EMPTY, tables: [{ name: "other" as TableName, columns: [] }] }]],
    [
      "one made between attempts",
      [EMPTY, { ...EMPTY, tables: [{ name: "other" as TableName, columns: [] }] }],
    ],
  ] as [string, Schema[]][])("a database holding %s returns 409", async (_, schemas) => {
    fake.schemas = schemas;
    const res = await postSetup(MINIMAL_SETUP);
    expect(res.status).toBe(409);
    expect((await res.json()).detail).toBe("Setup already exists; extend it with commands");
  });

  test("a channel listing an attribute twice returns 409", async () => {
    const res = await postChannel(["AbsDateTime", "TEMP1", "TEMP1"]);
    expect(res.status).toBe(409);
    expect((await res.json()).detail).toBe('Duplicate attribute "TEMP1" in virtual channel "stat"');
  });

  // The document is its own dictionary: a channel is resolved against `setup.attributes` alone,
  // before anything is written. error.test.ts owns the wordings; the detail here is this route's
  // proof that one reaches the client.
  test("a channel referencing an attribute the document never declares returns 422", async () => {
    const res = await postChannel(["AbsDateTime", "NOPE"]);
    expect(res.status).toBe(422);
    expect((await res.json()).detail).toBe('Unknown attribute "NOPE"');
    expect(fake.calls).toHaveLength(0);
  });

  const names = (count: number) => Array.from({ length: count }, (_, i) => `A${i}`);
  test.each([
    [
      "virtual channels",
      {
        ...MINIMAL_SETUP,
        virtual_channels: Object.fromEntries(
          names(MAX_TABLES + 1).map((id) => [id, { attributes: ["AbsDateTime", "TEMP1"] }]),
        ),
      },
      'Database "plant-a" would exceed its limit of 1000 virtual channels',
    ],
    [
      "attributes of a virtual channel",
      {
        attributes: Object.fromEntries(
          names(MAX_COLUMNS + 1).map((id) => [id, { type: "float32" }]),
        ),
        virtual_channels: { stat: { attributes: ["AbsDateTime", ...names(MAX_COLUMNS + 1)] } },
      },
      'Virtual channel "stat" would exceed its limit of 256 attributes',
    ],
  ])("a setup exceeding the limit of %s returns 422", async (_, setup, detail) => {
    const res = await postSetup(setup);
    expect(res.status).toBe(422);
    expect((await res.json()).detail).toBe(detail);
  });

  // column.test.ts owns the wordings; this proves one reaches the client, and that a document
  // refused in pass 1 never touches Postgres.
  test("a malformed entry returns 400 naming the cause, and writes nothing", async () => {
    const res = await postChannel(["AbsDateTime", "bogus(TEMP1)"]);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.detail).toBe("Validation failed");
    expect(body.errors[0].detail).toBe('Unknown statistical function "bogus"');
    expect(fake.calls).toHaveLength(0);
  });

  // `deltaT()` creates no attribute; a client `deltaT` is created like any other.
  test("deltaT() is stored as an unlinked column, a client deltaT beside it", async () => {
    const res = await postSetup({
      attributes: { ...MINIMAL_SETUP.attributes, deltaT: { type: "int16", unit: "ms" } },
      virtual_channels: { stat: { attributes: ["AbsDateTime", "TEMP1", "deltaT", "deltaT()"] } },
    });
    expect(res.status).toBe(201);

    const stream = createdTables()[0]!;
    expect(stream.columns).toEqual([
      { ...columnFrom(TEMP1), unit: "°C" },
      { ...columnFrom(DELTA_T), type: "int16", unit: "ms" },
      DELTA_T_COLUMN,
    ]);
    expect(createdAttributes().map((a) => a.name)).toEqual(["TEMP1", "deltaT"]);
  });

  describe("CHAN on a per-channel virtual channel", () => {
    const postProp = (prop: string[], attributes: string[]) =>
      postSetup({
        attributes: { CHAN: { type: "uint32", unit: "#", descr: "Channel" } },
        virtual_channels: { hits: { prop, attributes: ["AbsDateTime", ...attributes] } },
      });
    const storedColumns = () => createdTables()[0]!.columns;

    test("raw CHAN becomes a tag without a unit; a reduction of it stays a field", async () => {
      expect((await postProp(["STREAM", "HIT"], ["CHAN", "max(CHAN)"])).status).toBe(201);
      expect(storedColumns()).toEqual([
        { kind: "tag", name: "CHAN", type: "string", description: "Channel", attribute: "CHAN" },
        { ...columnFrom("CHAN", "max"), type: "uint32", unit: "#", description: "Channel" },
      ]);
    });

    test.each([
      [["HIT"], "tag"],
      [["STREAM", "STATUS"], "tag"],
      [["STREAM"], "field"],
      [["STREAM", "hit"], "field"],
    ])("prop %j makes CHAN a %s", async (prop, kind) => {
      expect((await postProp(prop, ["CHAN"])).status).toBe(201);
      expect(storedColumns()[0]!.kind).toBe(kind);
    });
  });

  // The premise the design rests on: the key fails `AttributeIdSchema`, and zod refuses the
  // document rather than dropping the entry — so a client cannot declare the server's id.
  test("deltaT() as an attribute key returns 400", async () => {
    const res = await postSetup({
      attributes: { "deltaT()": { type: "float64" } },
      virtual_channels: { v: { attributes: ["AbsDateTime"] } },
    });
    expect(res.status).toBe(400);
  });

  // The counts report the setup, not the document: AbsDateTime always counts, declared or not.
  // The first case is the live vJSON server's answer.
  test.each([
    [
      "AbsDateTime declared is not double-counted",
      {
        attributes: {
          AbsDateTime: { type: "dateTime" },
          REFNO: { type: "int64" },
          VOLTAGE: { type: "float32" },
          TEMP1: { type: "float32" },
        },
        virtual_channels: {
          v0: { attributes: ["AbsDateTime", "REFNO", "TEMP1"] },
          v1: { attributes: ["AbsDateTime", "REFNO", "VOLTAGE"] },
        },
      },
      { attributes: 4, virtualChannels: 2 },
    ],
    [
      "AbsDateTime undeclared still counts",
      {
        attributes: { TEMP1: { type: "float32" } },
        virtual_channels: { sensors: { attributes: ["AbsDateTime", "TEMP1"] } },
      },
      { attributes: 2, virtualChannels: 1 },
    ],
  ])("counts: %s", async (_, body, counts) => {
    const res = await postSetup(body);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual(counts);
  });

  test.each([
    ["an empty document", { attributes: {}, virtual_channels: {} }],
    ["attributes without channels", { ...MINIMAL_SETUP, virtual_channels: {} }],
  ])("%s returns 400", async (_, body) => {
    expect((await postSetup(body)).status).toBe(400);
    expect(fake.calls).toHaveLength(0);
  });

  // The wire enum admits `dateTime` so an AbsDateTime declaration validates; the domain does not.
  test("a non-reserved attribute of type dateTime returns 422", async () => {
    const res = await postSetup({
      ...MINIMAL_SETUP,
      attributes: { ...MINIMAL_SETUP.attributes, MyTime: { type: "dateTime" } },
    });
    expect(res.status).toBe(422);
    expect(fake.calls).toHaveLength(0);
  });
});
