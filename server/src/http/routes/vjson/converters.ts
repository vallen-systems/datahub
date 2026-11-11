import { UnknownAttributeError } from "#errors.ts";
import type { Schema } from "#storage/index.ts";
import {
  type Attribute,
  type AttributeName,
  type Column,
  type Display,
  type FieldType,
  type Table,
  type TableName,
  FIELD_TYPES,
} from "#types.ts";
import { type ParsedColumn, parseColumn, serializeColumn } from "./column.ts";
import type {
  VjsonAttribute,
  VjsonAttributeType,
  VjsonVirtualChannel,
  VjsonVirtualChannelAttribute,
} from "./common.schema.ts";
import {
  ABS_DATE_TIME_ID,
  DELTA_T_COLUMN,
  DELTA_T_WIRE,
  VJSON_ABS_DATE_TIME,
} from "./constants.ts";
import type { VjsonSetup, VjsonSetupRead } from "./setup.schema.ts";

/** A wire type the domain cannot store: `dateTime` on anything but `AbsDateTime`. */
export class UnsupportedTypeError extends Error {
  readonly attributeId: string;
  readonly type: string;

  constructor(attributeId: string, type: string) {
    super(`Attribute "${attributeId}" has unsupported type "${type}"`);
    this.name = "UnsupportedTypeError";
    this.attributeId = attributeId;
    this.type = type;
  }
}

export class SetupExistsError extends Error {
  constructor() {
    super("Setup exists");
    this.name = "SetupExistsError";
  }
}

export class NoSetupError extends Error {
  constructor() {
    super("No setup");
    this.name = "NoSetupError";
  }
}

/** Any schema is a setup, an Influx-created one included. */
export function hasSetup(schema: Schema): boolean {
  return schema.tables.length > 0 || schema.attributes.length > 0;
}

function normalizeLimits(limits: (number | null)[] | undefined): Display["limits"] {
  if (!limits || limits.length === 0) return undefined;
  return [limits[0] ?? null, limits[1] ?? null];
}

function parseDisplay(attr: VjsonAttribute): Display | undefined {
  const display: Display = {
    scale: attr.diagramScale ?? undefined,
    limits: normalizeLimits(attr.softLimits),
    format: attr.format ?? undefined,
  };
  return Object.values(display).some((v) => v !== undefined) ? display : undefined;
}

export function parseAttribute(id: string, attr: VjsonAttribute): Attribute {
  if (!FIELD_TYPES.includes(attr.type as FieldType)) {
    throw new UnsupportedTypeError(id, attr.type);
  }
  return {
    name: id as AttributeName,
    type: attr.type as Attribute["type"],
    unit: attr.unit ?? undefined,
    description: attr.descr ?? undefined,
    display: parseDisplay(attr),
  };
}

/** vJSON cannot name `bool`: read back as the nearest it has. */
function serializeType(type: Attribute["type"]): VjsonAttributeType {
  return type === "bool" ? "int16" : type;
}

export function serializeAttribute(attr: Attribute): VjsonAttribute {
  return {
    type: serializeType(attr.type),
    unit: attr.unit,
    descr: attr.description,
    diagramScale: attr.display?.scale,
    softLimits: attr.display?.limits,
    format: attr.display?.format,
  };
}

/** The attributes a spelling may name. */
export type AttributeDict = Map<AttributeName, Attribute>;

/** Channel properties whose rows come per measurement channel. */
const PER_CHANNEL_PROPERTIES = ["HIT", "STATUS"];

/** vJSON can't declare tags, so the edge infers each column's kind. */
function columnKind(parsed: ParsedColumn, properties: readonly string[]): Column["kind"] {
  // Hits and status records on several channels share a timestamp, so the channel must be part
  // of the series.
  const perChannel = properties.some((p) => PER_CHANNEL_PROPERTIES.includes(p));
  if (perChannel && parsed.attribute === "CHAN" && !parsed.preAggregateFn) return "tag";
  return "field";
}

/**
 * A spelling resolved against the dictionary. The description is the attribute's, and a field's
 * type and unit too, copied once and never read back through the link; the kind is the edge's own
 * rule, read off the channel's properties.
 */
function toColumn(spelling: string, dict: AttributeDict, properties: readonly string[]): Column {
  const parsed = parseColumn(spelling);
  if (parsed.attribute === undefined) return DELTA_T_COLUMN;
  const attribute = dict.get(parsed.attribute);
  if (attribute === undefined) throw new UnknownAttributeError(parsed.attribute);
  const { type, unit, description } = attribute;
  switch (columnKind(parsed, properties)) {
    case "tag":
      return {
        kind: "tag",
        name: parsed.name,
        attribute: parsed.attribute,
        type: "string",
        description,
      };
    case "field":
      return { kind: "field", ...parsed, type, unit, description };
  }
}

export function parseColumns(
  attributes: VjsonVirtualChannelAttribute[],
  dict: AttributeDict,
  properties: readonly string[],
): Column[] {
  return attributes.map((spelling) => toColumn(spelling, dict, properties));
}

export function parseVirtualChannel(
  id: string,
  vc: VjsonVirtualChannel,
  dict: AttributeDict,
): Table {
  return {
    name: id as TableName,
    title: vc.name ?? undefined,
    description: vc.descr ?? undefined,
    properties: vc.prop ?? undefined,
    // A data row leads with `AbsDateTime`; the schema pins it there and admits it nowhere else.
    columns: parseColumns(vc.attributes.slice(1), dict, vc.prop ?? []),
  };
}

/**
 * How this wire spells a column: `id`, or `fn(id)` when pre-aggregated. The id is the attribute's
 * name, not the column's own, so a GET followed by a POST re-declares the same column.
 * An ad hoc column has no attribute and gets `<table>.<name>`, which no dictionary entry backs.
 * `_deltaT` is the special case: the server's own column, always spelled `deltaT()`.
 */
export function spellColumn(table: string, column: Column): string {
  if (column.name === DELTA_T_COLUMN.name) return DELTA_T_WIRE;
  return serializeColumn(column.preAggregateFn, column.attribute ?? `${table}.${column.name}`);
}

export function serializeVirtualChannel(table: Table): VjsonVirtualChannel {
  return {
    name: table.title,
    descr: table.description,
    prop: table.properties,
    attributes: [ABS_DATE_TIME_ID, ...table.columns.map((c) => spellColumn(table.name, c))],
  };
}

/**
 * A client's `AbsDateTime` declaration is discarded — the server's definition wins. Channels
 * resolve against the document's own dictionary and nothing else: this endpoint creates a setup,
 * so an attribute it does not declare is unknown even if the database holds one.
 */
export function parseSetup(setup: VjsonSetup): {
  attributes: Attribute[];
  tables: Table[];
} {
  const attributes = Object.entries(setup.attributes)
    .filter(([id]) => id !== ABS_DATE_TIME_ID)
    .map(([id, attr]) => parseAttribute(id, attr));
  const dict: AttributeDict = new Map(attributes.map((a) => [a.name, a]));
  return {
    attributes,
    tables: Object.entries(setup.virtual_channels).map(([id, vc]) =>
      parseVirtualChannel(id, vc, dict),
    ),
  };
}

export function serializeSetup({
  attributes,
  tables,
}: {
  attributes: Attribute[];
  tables: Table[];
}): VjsonSetupRead {
  const attributeDict: Record<string, VjsonAttribute> = {};
  // Until a setup exists, answer `{}` rather than a lone `AbsDateTime`.
  if (attributes.length > 0 || tables.length > 0) {
    attributeDict[ABS_DATE_TIME_ID] = VJSON_ABS_DATE_TIME;
    for (const attribute of attributes) {
      // The synthesized `AbsDateTime` wins over a stored row.
      if (attribute.name === ABS_DATE_TIME_ID) continue;
      attributeDict[attribute.name] = serializeAttribute(attribute);
    }
  }

  const virtualChannelDict: Record<string, VjsonVirtualChannel> = {};
  for (const table of tables) {
    virtualChannelDict[table.name] = serializeVirtualChannel(table);
  }

  return { attributes: attributeDict, virtual_channels: virtualChannelDict };
}
