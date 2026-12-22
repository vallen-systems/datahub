import { describe, expect, test, vi, beforeEach } from "vitest";
import { createBaseApp } from "#http/factory.ts";
import { AUTH_HEADER, createTestToken, fakeWrite, SILENT_LOGGER } from "#http/test-utils/index.ts";
import { MAX_COLUMNS, MAX_TABLES, type Schema } from "#storage/index.ts";
import { columnFrom, field } from "#test-utils.ts";
import type { Attribute, AttributeName, Table, TableName, DatabaseName } from "#types.ts";
import { createCommandsRoute, type CommandsPort } from "./commands.ts";
import { DELTA_T_COLUMN } from "./constants.ts";

const DATABASE = "plant-a" as DatabaseName;
const TOKEN = createTestToken(["database:write"], [DATABASE]);
const TEMP1 = "TEMP1" as AttributeName;

/** The database a channel command resolves against. */
const STORED: Attribute[] = ["TEMP1", "VOLTAGE", "CURRENT", "CHAN"].map((name) => ({
  name: name as AttributeName,
  type: "float32",
}));

const SENSORS: Table = { name: "sensors" as TableName, columns: [] };
const POWER: Table = { name: "power" as TableName, columns: [] };

/** The database the commands apply to, with `tables` as its channels. */
const schemaOf = (...tables: Table[]): Schema => ({ tables, attributes: STORED });

let fake = fakeWrite([]);

const mockStorage: CommandsPort = {
  resolveToken: vi.fn<CommandsPort["resolveToken"]>(),
  write: (...args) => fake.write(...args),
};

const plan = () => fake.calls[0]?.plan ?? {};
const createdAttributes = () => plan().addAttributes ?? [];
const createdTables = () => plan().addTables ?? [];
const addedColumns = () =>
  [...(plan().addTableColumns ?? [])].map(([table, columns]) => ({ table, columns }));

const app = createBaseApp(SILENT_LOGGER).route("/", createCommandsRoute(mockStorage));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(mockStorage.resolveToken).mockResolvedValue(TOKEN);
  fake = fakeWrite([schemaOf(SENSORS)]);
});

const postCommands = (body: unknown) =>
  app.request("/", {
    method: "POST",
    headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

describe("POST /", () => {
  describe("addAttribute", () => {
    const post = (attributeId: string) =>
      postCommands({ commands: [{ cmdName: "addAttribute", attributeId, type: "float32" }] });

    test("calls storage with correct args", async () => {
      const res = await post("NEW");
      expect(res.status).toBe(201);
      expect(createdAttributes()).toHaveLength(1);
      const attr = createdAttributes()[0]!;
      expect(fake.calls[0]!.database).toBe(DATABASE);
      expect(attr.name).toBe("NEW");
      expect(attr.type).toBe("float32");
    });

    test("duplicate returns 409", async () => {
      expect((await post("VOLTAGE")).status).toBe(409);
    });

    // Refused rather than discarded: a silent accept would report an attribute that never landed,
    // and would let a client shadow the server's AbsDateTime on GET /setup.
    test("an attribute of AbsDateTime returns 400, naming it", async () => {
      const res = await post("AbsDateTime");
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.errors[0].detail).toBe(
        'Reserved attribute "AbsDateTime": the server owns its definition',
      );
      expect(fake.calls).toHaveLength(0);
    });

    // The server's column is `_deltaT`, so the plain name is free.
    test("an attribute named deltaT is an ordinary attribute", async () => {
      expect((await post("deltaT")).status).toBe(201);
      expect(createdAttributes()[0]!.name).toBe("deltaT");
    });
  });

  describe("addVirtualChannel", () => {
    const post = (attributes: string[]) =>
      postCommands({
        commands: [{ cmdName: "addVirtualChannel", virtualChannelId: "power", attributes }],
      });

    test("duplicate returns 409", async () => {
      fake.schemas = [schemaOf(POWER)];
      expect((await post(["AbsDateTime", "TEMP1"])).status).toBe(409);
    });

    // The last run decides: a channel a concurrent writer added while `write` restarted.
    test("a channel added between attempts returns 409", async () => {
      fake.schemas = [schemaOf(), schemaOf(POWER)];
      const res = await post(["AbsDateTime", "TEMP1"]);
      expect(res.status).toBe(409);
      expect((await res.json()).detail).toBe('Duplicate virtual channel "power"');
    });

    // Resolved before anything is written, so nothing reaches Postgres.
    test("an attribute the database does not hold returns 422", async () => {
      expect((await post(["AbsDateTime", "NOPE"])).status).toBe(422);
      expect(createdTables()).toHaveLength(0);
    });
  });

  describe("addVirtualChannelAttributes", () => {
    const post = (attributes: string[]) =>
      postCommands({
        commands: [
          { cmdName: "addVirtualChannelAttributes", virtualChannelId: "sensors", attributes },
        ],
      });

    test("calls storage with correct args", async () => {
      const res = await post(["VOLTAGE", "min(TEMP1)"]);
      expect(res.status).toBe(201);
      const { table: tableId, columns } = addedColumns()[0]!;
      expect(fake.calls[0]!.database).toBe(DATABASE);
      expect(tableId).toBe("sensors");
      expect(columns).toEqual([columnFrom("VOLTAGE"), columnFrom(TEMP1, "min")]);
    });

    // Every entry here is a column — no leading timestamp slot as in a setup channel — so the
    // parser judges them all, and refuses the one the row already carries positionally.
    test("naming AbsDateTime returns 400", async () => {
      const res = await post(["A", "AbsDateTime"]);
      expect(res.status).toBe(400);
      expect(fake.calls).toHaveLength(0);
    });

    test("deltaT() becomes an unlinked column", async () => {
      expect((await post(["deltaT()"])).status).toBe(201);
      const { columns } = addedColumns()[0]!;
      expect(columns).toEqual([DELTA_T_COLUMN]);
    });

    test("CHAN on a stored hit channel becomes a tag", async () => {
      fake.schemas = [schemaOf({ ...SENSORS, properties: ["HIT"] })];
      expect((await post(["CHAN"])).status).toBe(201);
      const { columns } = addedColumns()[0]!;
      expect(columns).toEqual([{ kind: "tag", name: "CHAN", type: "string", attribute: "CHAN" }]);
    });

    test("unknown virtual channel returns 422", async () => {
      fake.schemas = [schemaOf()];
      expect((await post(["TEMP1"])).status).toBe(422);
    });

    test("two commands for one channel add both", async () => {
      const res = await postCommands({
        commands: [
          {
            cmdName: "addVirtualChannelAttributes",
            virtualChannelId: "sensors",
            attributes: ["TEMP1"],
          },
          {
            cmdName: "addVirtualChannelAttributes",
            virtualChannelId: "sensors",
            attributes: ["VOLTAGE"],
          },
        ],
      });
      expect(res.status).toBe(201);
      expect(addedColumns()).toEqual([
        { table: "sensors", columns: [columnFrom(TEMP1), columnFrom("VOLTAGE")] },
      ]);
    });

    // The detail here is this route's proof that a wording reaches the client.
    test("duplicate column returns 409, naming it", async () => {
      const sent = "min(TEMP1)";
      fake.schemas = [schemaOf({ ...SENSORS, columns: [columnFrom(TEMP1, "min")] })];
      const res = await post([sent]);
      expect(res.status).toBe(409);
      expect((await res.json()).detail).toBe(
        `Duplicate attribute "${sent}" in virtual channel "sensors"`,
      );
    });
  });

  describe("batch", () => {
    test("a database without a setup returns 409", async () => {
      fake.schemas = [{ tables: [], attributes: [] }];
      const res = await postCommands({
        commands: [{ cmdName: "addAttribute", attributeId: "NEW", type: "float32" }],
      });
      expect(res.status).toBe(409);
      expect((await res.json()).detail).toBe("No setup; create it before sending commands");
    });

    test.each([
      [
        "virtual channels",
        Array.from({ length: MAX_TABLES }, (_, i): Table => ({
          name: `t${i}` as TableName,
          columns: [],
        })),
        { cmdName: "addVirtualChannel", virtualChannelId: "power", attributes: ["AbsDateTime"] },
        'Database "plant-a" would exceed its limit of 1000 virtual channels',
      ],
      [
        "attributes of a virtual channel",
        [{ ...SENSORS, columns: Array.from({ length: MAX_COLUMNS }, (_, i) => field(`f${i}`)) }],
        {
          cmdName: "addVirtualChannelAttributes",
          virtualChannelId: "sensors",
          attributes: ["TEMP1"],
        },
        'Virtual channel "sensors" would exceed its limit of 256 attributes',
      ],
    ])("commands exceeding the limit of %s return 422", async (_, tables, command, detail) => {
      fake.schemas = [schemaOf(...tables)];
      const res = await postCommands({ commands: [command] });
      expect(res.status).toBe(422);
      expect((await res.json()).detail).toBe(detail);
    });

    test("an unknown command name returns 400", async () => {
      const res = await postCommands({ commands: [{ cmdName: "bogus" }] });
      expect(res.status).toBe(400);
      expect(fake.calls).toHaveLength(0);
    });

    test("counts the commands per name", async () => {
      const res = await postCommands({
        commands: [
          { cmdName: "addAttribute", attributeId: "AMPS", type: "float32" },
          { cmdName: "addAttribute", attributeId: "VOLTS", type: "float32" },
          {
            cmdName: "addVirtualChannel",
            virtualChannelId: "power",
            attributes: ["AbsDateTime", "CURRENT"],
          },
          {
            cmdName: "addVirtualChannelAttributes",
            virtualChannelId: "sensors",
            attributes: ["CURRENT"],
          },
        ],
      });
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({
        addAttribute: 2,
        addVirtualChannel: 1,
        addVirtualChannelAttributes: 1,
      });
      expect(createdAttributes()).toHaveLength(2);
    });

    test("an unknown attribute (422) is answered before a duplicate (409)", async () => {
      const res = await postCommands({
        commands: [
          { cmdName: "addAttribute", attributeId: "TEMP1", type: "float32" },
          {
            cmdName: "addVirtualChannel",
            virtualChannelId: "new",
            attributes: ["AbsDateTime", "NOPE"],
          },
        ],
      });
      expect(res.status).toBe(422);
    });

    test("empty commands array returns zero counts", async () => {
      const res = await postCommands({ commands: [] });
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({
        addAttribute: 0,
        addVirtualChannel: 0,
        addVirtualChannelAttributes: 0,
      });
    });

    // Applied first, and resolvable first: the channel copies the type of an attribute that did
    // not exist when the batch arrived.
    test("a channel may use an attribute the same batch adds, whatever the order sent", async () => {
      await postCommands({
        commands: [
          {
            cmdName: "addVirtualChannel",
            virtualChannelId: "new_vc",
            attributes: ["AbsDateTime", "NEWATTR"],
          },
          { cmdName: "addAttribute", attributeId: "NEWATTR", type: "int64" },
        ],
      });
      expect(createdTables()[0]!.columns).toEqual([{ ...columnFrom("NEWATTR"), type: "int64" }]);
    });
  });
});
