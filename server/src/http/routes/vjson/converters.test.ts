import { describe, expect, test } from "vitest";
import { UnknownAttributeError } from "#errors.ts";
import { columnFrom, field } from "#test-utils.ts";
import type { Attribute, AttributeName, Table, TableName } from "#types.ts";
import type { VjsonVirtualChannel } from "./common.schema.ts";
import { DELTA_T_COLUMN } from "./constants.ts";
import {
  parseAttribute,
  parseColumns,
  parseSetup,
  serializeAttribute,
  serializeSetup,
  parseVirtualChannel,
  serializeVirtualChannel,
  UnsupportedTypeError,
  type AttributeDict,
} from "./converters.ts";
import { SetupReadSchema, SetupSchema, type VjsonSetup } from "./setup.schema.ts";

const TEMP1 = "TEMP1" as AttributeName;
const TEMP2 = "TEMP2" as AttributeName;
const VAL1 = "VAL1" as AttributeName;
const DELTA_T = "deltaT" as AttributeName;

/** The dictionary every channel below resolves against. */
const DICT: AttributeDict = new Map(
  [TEMP1, TEMP2, VAL1, DELTA_T].map((name) => [name, { name, type: "float32" }]),
);

describe("parseAttribute", () => {
  test("all fields", () => {
    expect(
      parseAttribute("TEMP1", {
        type: "float32",
        unit: "°C",
        descr: "Temperature sensor",
        diagramScale: "log",
        softLimits: [-10.0, 100.0],
        format: "%.2f",
      }),
    ).toEqual({
      name: "TEMP1",
      type: "float32",
      unit: "°C",
      description: "Temperature sensor",
      display: { scale: "log", limits: [-10.0, 100.0], format: "%.2f" },
    });
  });

  test("minimal", () => {
    expect(parseAttribute("COUNT", { type: "int32" })).toEqual({
      name: "COUNT",
      type: "int32",
      unit: undefined,
      description: undefined,
      display: undefined,
    });
  });

  test.each([
    [[], undefined],
    [[0], [0, null]],
    [
      [null, null],
      [null, null],
    ],
  ])("softLimits %j normalizes to %j", (softLimits, limits) => {
    const attribute = parseAttribute("T", { type: "float32", softLimits });
    expect(attribute.display?.limits).toEqual(limits);
  });

  test("rejects dateTime type, naming the attribute and the type", () => {
    expect(() => parseAttribute("MyTime", { type: "dateTime" })).toThrow(
      new UnsupportedTypeError("MyTime", "dateTime"),
    );
  });

  test("rejects string type", () => {
    expect(() => parseAttribute("Label", { type: "string" as never })).toThrow(
      UnsupportedTypeError,
    );
  });
});

describe("serializeAttribute", () => {
  test("roundtrip all fields", () => {
    const attribute: Attribute = {
      name: TEMP1,
      type: "float32",
      unit: "°C",
      description: "Temperature sensor",
      display: { scale: "log", limits: [-10.0, 100.0], format: "%.2f" },
    };
    expect(serializeAttribute(attribute)).toEqual({
      type: "float32",
      unit: "°C",
      descr: "Temperature sensor",
      diagramScale: "log",
      softLimits: [-10.0, 100.0],
      format: "%.2f",
    });
  });

  test("roundtrip minimal", () => {
    expect(serializeAttribute({ name: "COUNT" as AttributeName, type: "int32" })).toEqual({
      type: "int32",
      unit: undefined,
      descr: undefined,
      diagramScale: undefined,
      softLimits: undefined,
      format: undefined,
    });
  });

  test("bool, which vJSON cannot name, reads back as int16", () => {
    expect(serializeAttribute({ name: VAL1, type: "bool" }).type).toBe("int16");
  });
});

describe("parseVirtualChannel", () => {
  test("all fields, strips AbsDateTime", () => {
    expect(
      parseVirtualChannel(
        "temp_log",
        {
          name: "Temperature Log",
          descr: "Main temp stream",
          prop: ["hidden", "compressed"],
          attributes: ["AbsDateTime", "TEMP1", "TEMP2"],
        },
        DICT,
      ),
    ).toEqual({
      name: "temp_log" as TableName,
      title: "Temperature Log",
      description: "Main temp stream",
      properties: ["hidden", "compressed"],
      columns: [columnFrom(TEMP1), columnFrom(TEMP2)],
    });
  });

  test("minimal, no title", () => {
    expect(parseVirtualChannel("ch1", { attributes: ["AbsDateTime", "VAL1"] }, DICT)).toEqual({
      name: "ch1" as TableName,
      title: undefined,
      description: undefined,
      properties: undefined,
      columns: [columnFrom(VAL1)],
    });
  });

  test("AbsDateTime is positional, never a column", () => {
    expect(parseVirtualChannel("ch1", { attributes: ["AbsDateTime"] }, DICT).columns).toEqual([]);
  });
});

describe("serializeVirtualChannel", () => {
  test("roundtrip all fields", () => {
    const table: Table = {
      name: "temp_log" as TableName,
      title: "Temperature Log",
      description: "Main temp stream",
      properties: ["hidden", "compressed"],
      columns: [columnFrom(TEMP1), columnFrom(TEMP2)],
    };
    expect(serializeVirtualChannel(table)).toEqual({
      name: "Temperature Log",
      descr: "Main temp stream",
      prop: ["hidden", "compressed"],
      attributes: ["AbsDateTime", "TEMP1", "TEMP2"],
    });
  });

  test("an empty channel is just AbsDateTime", () => {
    const empty: Table = { name: "ch1" as TableName, title: "ch1", columns: [] };
    expect(serializeVirtualChannel(empty).attributes).toEqual(["AbsDateTime"]);
  });

  // Only the Influx write path creates one; vJSON must still be able to name it.
  test("an ad hoc column is spelled <table>.<name>", () => {
    const table: Table = {
      name: "tank" as TableName,
      title: "tank",
      columns: [field("temp")],
    };
    expect(serializeVirtualChannel(table).attributes).toEqual(["AbsDateTime", "tank.temp"]);
  });
});

describe("parseColumns", () => {
  // Every entry is a column — no leading timestamp slot as in a channel — and each copies the
  // type, unit and description of the attribute it names; a pre-aggregated one keeps the unit.
  test("resolves every entry against the dictionary", () => {
    const meta = { type: "int16", unit: "°C", description: "Tank" } as const;
    const dict: AttributeDict = new Map([[TEMP1, { name: TEMP1, ...meta }]]);
    expect(parseColumns(["TEMP1", "var(TEMP1)"], dict, [])).toEqual([
      { ...columnFrom(TEMP1), ...meta },
      { ...columnFrom(TEMP1, "var"), ...meta },
    ]);
  });

  test("deltaT() has no attribute to resolve: the edge states the column", () => {
    expect(parseColumns(["deltaT()"], new Map(), [])).toEqual([
      { kind: "field", name: "_deltaT", type: "float64", unit: "s" },
    ]);
  });

  test("an attribute the dictionary does not hold is unknown", () => {
    expect(() => parseColumns(["NOPE"], DICT, [])).toThrow(new UnknownAttributeError("NOPE"));
  });
});

// The canonical mixed shape of the live vJSON server and the API docs' own setup example,
// plus the two deltaT spellings side by side to show they are separate columns.
test("a virtual channel round-trips every column shape", () => {
  const attributes: VjsonVirtualChannel["attributes"] = [
    "AbsDateTime",
    "TEMP1",
    "min(TEMP1)",
    "deltaT",
    "deltaT()",
  ];
  const table = parseVirtualChannel("stat", { attributes }, DICT);
  // `deltaT()` stores as `_deltaT`; a client's own `deltaT` is an ordinary column.
  expect(table.columns).toEqual([
    columnFrom(TEMP1),
    columnFrom(TEMP1, "min"),
    columnFrom(DELTA_T),
    DELTA_T_COLUMN,
  ]);
  expect(serializeVirtualChannel(table).attributes).toEqual(attributes);
});

describe("parseSetup / serializeSetup", () => {
  const setup: VjsonSetup = {
    attributes: {
      AbsDateTime: { type: "dateTime" as const },
      TEMP1: { type: "float32" as const, unit: "°C" },
    },
    virtual_channels: { stat: { attributes: ["AbsDateTime", "TEMP1", "min(TEMP1)"] } },
  };

  test("round-trips a document", () => {
    const serialized = serializeSetup(parseSetup(setup));
    expect(serialized.attributes.TEMP1).toMatchObject({ type: "float32", unit: "°C" });
    expect(serialized.virtual_channels.stat!.attributes).toEqual(
      setup.virtual_channels.stat!.attributes,
    );
  });

  // The endpoint creates a setup, so the document is the whole dictionary: a database that
  // already holds the attribute does not make the channel resolvable.
  test("a channel may only name an attribute the document itself declares", () => {
    expect(() =>
      parseSetup({
        attributes: {},
        virtual_channels: { stat: { attributes: ["AbsDateTime", "TEMP1"] } },
      }),
    ).toThrow(new UnknownAttributeError("TEMP1"));
  });

  test("AbsDateTime is stripped on parse and synthesized on serialize", () => {
    const parsed = parseSetup(setup);
    expect(parsed.attributes.map((t) => t.name)).toEqual(["TEMP1"]);
    expect(serializeSetup(parsed).attributes.AbsDateTime).toEqual({
      type: "dateTime",
      descr: "Absolute time, ISO8601, UTC zulu zone",
    });
  });

  // An ad hoc id is spelled by its channel, but has no dictionary entry until it has a type.
  test("an ad hoc column is spelled, never listed", () => {
    const serialized = serializeSetup({
      attributes: [{ name: TEMP1, type: "float32" }],
      tables: [
        {
          name: "tank" as TableName,
          title: "tank",
          columns: [columnFrom(TEMP1), field("temp")],
        },
      ],
    });
    expect(Object.keys(serialized.attributes)).toEqual(["AbsDateTime", "TEMP1"]);
    expect(serialized.virtual_channels.tank!.attributes).toEqual([
      "AbsDateTime",
      "TEMP1",
      "tank.temp",
    ]);
    // Listable, never sendable.
    expect(SetupReadSchema.safeParse(serialized).success).toBe(true);
    expect(SetupSchema.safeParse(serialized).success).toBe(false);
  });

  test("nothing stored serializes to the empty document", () => {
    expect(serializeSetup({ attributes: [], tables: [] })).toEqual({
      attributes: {},
      virtual_channels: {},
    });
  });
});
