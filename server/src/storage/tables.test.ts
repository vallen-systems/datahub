import { expect } from "vitest";
import { UnknownDatabaseError, UnknownTableError } from "#errors.ts";
import { columnFrom, field, tag } from "#test-utils.ts";
import type {
  Attribute,
  AttributeName,
  ColumnName,
  DatabaseName,
  Table,
  TableName,
} from "#types.ts";
import { isUniqueViolation, type Sql } from "./client.ts";
import { deleteTable, getSchema, getTable, listTables } from "./tables.ts";
import {
  batchOf,
  countPoints,
  createTable,
  fetchAllPages,
  test,
  writeData,
} from "./test-utils/index.ts";
import { write } from "./write.ts";

const SENSORS = "sensors" as TableName;
const TEMP1 = "TEMP1" as AttributeName;
const VOLTAGE = "VOLTAGE" as AttributeName;
// No attribute to copy a type from; the Influx write path, the only writer of one, infers it from the literal.
const ADHOC = field("adhoc");
const SITE = tag("site");
const VALUE = field("value");

/** `limit: 2`, so a few tables span pages. */
const listAll = (sql: Sql, database: DatabaseName) =>
  fetchAllPages((cursor) => listTables(sql, database, { limit: 2, cursor }));

test("attributes list in name order, every field kept", async ({ sql, database }) => {
  const minimal: Attribute = { name: TEMP1, type: "float32" };
  const full: Attribute = {
    name: "A" as AttributeName,
    type: "float32",
    unit: "°C",
    description: "Temperature sensor",
    display: { scale: "lin", limits: [-10.0, 50.0], format: "%.1f" },
  };
  await write(sql, database, () => ({ addAttributes: [minimal, full] }));
  expect((await getSchema(sql, database)).attributes).toEqual([full, minimal]);
});

test("list summaries in byte order", async ({ sql, database }) => {
  await createTable(sql, database, {
    name: SENSORS,
    title: "Temperature sensor",
    description: "Measures temperature",
    properties: ["indoor"],
    columns: [SITE, columnFrom(TEMP1)],
  });
  // Created last, listed first: uppercase sorts before lowercase, and `_` between them.
  await createTable(sql, database, { name: "a_b" as TableName, columns: [] });
  await createTable(sql, database, { name: "Z" as TableName, columns: [] });
  expect(await listAll(sql, database)).toEqual([
    { name: "Z" },
    { name: "a_b" },
    { name: SENSORS, title: "Temperature sensor", description: "Measures temperature" },
  ]);
});

test("list is empty for a database without tables, an error for an unknown one", async ({
  sql,
  database,
}) => {
  expect(await listTables(sql, database, { limit: 1 })).toEqual({ items: [] });
  await expect(listTables(sql, "nope" as DatabaseName, { limit: 1 })).rejects.toThrow(
    new UnknownDatabaseError("nope"),
  );
});

// The last column shows the name is stored verbatim, not derived from the attribute.
test("get returns one table", async ({ sql, database }) => {
  const sensors: Table = {
    name: SENSORS,
    title: "Sensors",
    properties: ["indoor", "floor1"],
    columns: [
      SITE,
      columnFrom(TEMP1),
      columnFrom(TEMP1, "min"),
      { kind: "field", name: "temp" as ColumnName, type: "float32", attribute: VOLTAGE },
    ],
  };
  await createTable(sql, database, sensors);
  await createTable(sql, database, { name: "other" as TableName, columns: [VALUE] });
  expect(await getTable(sql, database, SENSORS)).toEqual(sensors);
});

test("deleteTable removes one table and its data, keeping the attributes", async ({
  sql,
  database,
}) => {
  const other = "other" as TableName;
  await createTable(sql, database, {
    name: SENSORS,
    columns: [columnFrom("A1"), columnFrom("A2")],
  });
  await createTable(sql, database, { name: other, columns: [columnFrom("A1")] });
  await writeData(sql, database, batchOf(SENSORS, [1], { A1: [1], A2: [2] }));
  await writeData(sql, database, batchOf(other, [1, 2, 3], { A1: [1, 2, 3] }));

  await deleteTable(sql, database, SENSORS);

  const { tables, attributes } = await getSchema(sql, database);
  expect(tables.map((t) => t.name)).toEqual([other]);
  expect(attributes.map((a) => a.name)).toEqual(["A1", "A2"]);
  expect(await countPoints(sql)).toBe(3);
  await expect(deleteTable(sql, database, SENSORS)).rejects.toThrow(UnknownTableError);
});

// The null has to survive the int8[] cast and the jsonb read-back.
test("column without an attribute is stored unlinked", async ({ sql, database }) => {
  const columns = [columnFrom(TEMP1), ADHOC, columnFrom(VOLTAGE)];
  await createTable(sql, database, { name: SENSORS, columns });
  const [table] = (await getSchema(sql, database)).tables;
  expect(table!.columns).toEqual(columns);
});

// Unreachable through the API, so asserted directly: without the partial index a table could
// link one attribute twice for the same function, and a table read would carry both.
test("two raw columns for one attribute violate the unique index", async ({ sql, database }) => {
  await createTable(sql, database, { name: SENSORS, columns: [columnFrom(TEMP1)] });
  await expect(
    sql`
      INSERT INTO columns (table_id, name, attribute_id, kind, type)
      SELECT t.id, 'other', ct.id, 'field', 'float32' FROM tables t
      JOIN attributes ct ON ct.database_id = t.database_id
      WHERE t.database_id = (SELECT id FROM databases WHERE name = ${database})
        AND t.name = ${SENSORS} AND ct.name = ${TEMP1}
    `,
  ).rejects.toSatisfy(isUniqueViolation);
});

// Every kind in one list, in declaration order: the caller reading it positionally needs the
// interleaving. Added columns follow the stored ones.
test("columns come back in declaration order, tags among them", async ({ sql, database }) => {
  await createTable(sql, database, {
    name: SENSORS,
    columns: [columnFrom(VOLTAGE), SITE, columnFrom(TEMP1)],
  });
  await write(sql, database, () => ({
    addTableColumns: new Map([[SENSORS, [columnFrom(TEMP1, "min"), ADHOC]]]),
  }));
  expect((await getSchema(sql, database)).tables[0]!.columns).toEqual([
    columnFrom(VOLTAGE),
    SITE,
    columnFrom(TEMP1),
    columnFrom(TEMP1, "min"),
    ADHOC,
  ]);
});

test("unit and description are stored trimmed, empty as absent", async ({ sql, database }) => {
  await createTable(sql, database, {
    name: SENSORS,
    columns: [
      { ...VALUE, unit: " °C ", description: "  " },
      { ...SITE, description: "Site " },
    ],
  });
  expect((await getSchema(sql, database)).tables[0]!.columns).toEqual([
    { ...VALUE, unit: "°C" },
    { ...SITE, description: "Site" },
  ]);
});

// Unreachable through the API: `TagColumn.unit` is `never`.
test("a tag with a unit violates the kind check", async ({ sql, database }) => {
  await createTable(sql, database, { name: SENSORS, columns: [SITE] });
  await expect(
    sql`UPDATE columns SET unit = 'm' WHERE kind = 'tag' AND name = ${SITE.name}`,
  ).rejects.toMatchObject({
    code: "23514",
  });
});
