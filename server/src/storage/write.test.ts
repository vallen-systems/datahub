import { AssertionError } from "node:assert/strict";
import { expect } from "vitest";
import {
  ColumnLimitError,
  DuplicateAttributeError,
  DuplicateColumnError,
  DuplicateTableError,
  TableLimitError,
  UnknownAttributeError,
  UnknownDatabaseError,
  UnknownTableError,
} from "#errors.ts";
import { columnFrom, field, tag } from "#test-utils.ts";
import {
  TAGLESS,
  type AttributeName,
  type Column,
  type DatabaseName,
  type TableName,
} from "#types.ts";
import type { SqlClient } from "./client.ts";
import { lockDatabase } from "./databases.ts";
import { readSchema } from "./tables.ts";
import { MAX_TAG_SETS } from "./tags.ts";
import {
  batchOf,
  countPoints,
  createTable,
  readRows,
  tagSetsOf,
  test,
  untilBlocked,
  writeData,
} from "./test-utils/index.ts";
import type { Schema } from "./types.ts";
import {
  checkPlan,
  insertColumns,
  MAX_COLUMNS,
  MAX_TABLES,
  write,
  type WritePlan,
  type WriteBatch,
} from "./write.ts";

const SENSORS = "sensors" as TableName;
const OTHER = "other" as TableName;
const TEMP = "TEMP" as AttributeName;
const SITE = tag("site");
const VALUE = field("value");
const WATTS = field("watts");

/** A plan that ignores the schema. */
const fixed = (plan: WritePlan) => () => plan;

test("a new table with a tag column and its rows, in one call", async ({ sql, database }) => {
  const { addedRows } = await write(
    sql,
    database,
    fixed({
      addTables: [{ name: SENSORS, columns: [SITE, VALUE] }],
      addRows: [batchOf(SENSORS, [1, 1], { value: [1, 2] }, [{ site: "a" }, {}])],
    }),
  );
  expect(addedRows).toEqual(new Map([[SENSORS, 2]]));
  expect(await readSchema(sql, database)).toEqual({
    tables: [{ name: SENSORS, columns: [SITE, VALUE] }],
    attributes: [],
  });
});

test("columns name a table and an attribute added earlier in the plan", async ({
  sql,
  database,
}) => {
  await write(
    sql,
    database,
    fixed({
      addAttributes: [{ name: TEMP, type: "float32" }],
      addTables: [{ name: SENSORS, columns: [columnFrom(TEMP)] }],
      addTableColumns: new Map([[SENSORS, [columnFrom(TEMP, "max")]]]),
    }),
  );
  expect(await readSchema(sql, database)).toEqual({
    tables: [{ name: SENSORS, columns: [columnFrom(TEMP), columnFrom(TEMP, "max")] }],
    attributes: [{ name: TEMP, type: "float32" }],
  });
});

const STORED: Schema = {
  tables: [{ name: SENSORS, columns: [SITE, VALUE] }],
  attributes: [{ name: TEMP, type: "float32" }],
};
const newTable = (columns: Column[]) => ({ name: OTHER, columns });
const DB = "db" as DatabaseName;

test.for([
  [{ addAttributes: [{ name: TEMP, type: "float32" }] }, new DuplicateAttributeError(TEMP)],
  [{ addTables: [{ ...newTable([]), name: SENSORS }] }, new DuplicateTableError(SENSORS)],
  [{ addTables: [newTable([WATTS, WATTS])] }, new DuplicateColumnError(OTHER, "watts")],
  [{ addTables: [newTable([columnFrom("NOPE")])] }, new UnknownAttributeError("NOPE")],
  [{ addTableColumns: new Map([[OTHER, [WATTS]]]) }, new UnknownTableError(OTHER)],
  [{ addTableColumns: new Map([[SENSORS, [VALUE]]]) }, new DuplicateColumnError(SENSORS, "value")],
  [
    { addTableColumns: new Map([[SENSORS, [columnFrom("NOPE")]]]) },
    new UnknownAttributeError("NOPE"),
  ],
] as [WritePlan, Error][])("checkPlan refuses %o", ([plan, problem]) => {
  expect(() => checkPlan(DB, STORED, plan)).toThrow(problem);
});

test.for([
  [
    "rows for an unknown table",
    { addRows: [batchOf(OTHER, [1], { value: [1] })] },
    "unknown table",
  ],
  ["an unknown field", { addRows: [batchOf(SENSORS, [1], { watts: [1] })] }, "unknown field"],
  ["a tag named as a field", { addRows: [batchOf(SENSORS, [1], { site: [1] })] }, "unknown field"],
  [
    "a second batch for one table",
    { addRows: [batchOf(SENSORS, [1], { value: [1] }), batchOf(SENSORS, [2], { value: [2] })] },
    "Second batch",
  ],
  ["ragged fields", { addRows: [batchOf(SENSORS, [1, 2], { value: [1] })] }, "1 values for 2"],
  [
    "ragged tags",
    { addRows: [batchOf(SENSORS, [1, 2], { value: [1, 2] }, [{ site: "a" }])] },
    "Tag sets (1)",
  ],
  [
    "an unknown tag",
    { addRows: [batchOf(SENSORS, [1], { value: [1] }, [{ nope: "a" }])] },
    "unknown tag",
  ],
  [
    "a field named as a tag",
    { addRows: [batchOf(SENSORS, [1], { value: [1] }, [{ value: "a" }])] },
    "unknown tag",
  ],
  // Presence is identity, so "" would spell the shorter set a second way.
  [
    "an empty tag value",
    { addRows: [batchOf(SENSORS, [1], { value: [1] }, [{ site: "" }])] },
    "empty value",
  ],
] as [string, WritePlan, string][])("checkPlan: %s fails an assertion", ([, plan, message]) => {
  expect(() => checkPlan(DB, STORED, plan)).toThrow(
    expect.objectContaining({
      constructor: AssertionError,
      message: expect.stringContaining(message),
    }),
  );
});

const tablesOf = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ name: `t${i}` as TableName, columns: [] }));
const fieldsOf = (count: number) => Array.from({ length: count }, (_, i) => field(`f${i}`));

test("checkPlan allows tables up to the limit", () => {
  // `STORED` has one.
  expect(() => checkPlan(DB, STORED, { addTables: tablesOf(MAX_TABLES - 1) })).not.toThrow();
  expect(() => checkPlan(DB, STORED, { addTables: tablesOf(MAX_TABLES) })).toThrow(
    new TableLimitError(DB, MAX_TABLES),
  );
});

test.for([
  [OTHER, (count: number): WritePlan => ({ addTables: [newTable(fieldsOf(count))] })],
  // `SENSORS` has two.
  [
    SENSORS,
    (count: number): WritePlan => ({ addTableColumns: new Map([[SENSORS, fieldsOf(count - 2)]]) }),
  ],
] as const)("checkPlan allows columns of %s up to the limit", ([table, plan]) => {
  expect(() => checkPlan(DB, STORED, plan(MAX_COLUMNS))).not.toThrow();
  expect(() => checkPlan(DB, STORED, plan(MAX_COLUMNS + 1))).toThrow(
    new ColumnLimitError(table, MAX_COLUMNS),
  );
});

test("checkPlan never refuses a plan adding no tables or columns to a schema over the limits", () => {
  const [full, ...rest] = tablesOf(MAX_TABLES + 1);
  const schema: Schema = {
    tables: [{ ...full!, columns: fieldsOf(MAX_COLUMNS + 1) }, ...rest],
    attributes: [],
  };
  const plan: WritePlan = {
    addAttributes: [{ name: TEMP, type: "float32" }],
    addTableColumns: new Map([[full!.name, []]]),
    addRows: [batchOf(full!.name, [1], { f0: [1] })],
  };
  expect(() => checkPlan(DB, schema, plan)).not.toThrow();
});

test("an empty plan returns it and stores nothing", async ({ sql, database }) => {
  const schemas: Schema[] = [];
  const { plan, addedRows } = await write(sql, database, (schema) => {
    schemas.push(schema);
    return { addRows: [], report: "nothing" };
  });
  expect(plan).toEqual({ addRows: [], report: "nothing" });
  expect(addedRows).toEqual(new Map());
  expect(schemas).toEqual([{ tables: [], attributes: [] }]);
  expect(await readSchema(sql, database)).toEqual({ tables: [], attributes: [] });
});

test("stored rows are skipped and only new ones counted, per table", async ({ sql, database }) => {
  await write(
    sql,
    database,
    fixed({
      addTables: [
        { name: SENSORS, columns: [VALUE, WATTS] },
        { name: OTHER, columns: [VALUE] },
      ],
      addRows: [batchOf(SENSORS, [1], { value: [1] }), batchOf(OTHER, [1, 2], { value: [1, 2] })],
    }),
  );
  const { addedRows } = await write(
    sql,
    database,
    fixed({
      addRows: [
        // TS1 value is stored; its watts and TS2 are new. TS3 holds only nulls: no row.
        batchOf(SENSORS, [1, 2, 3], { value: [9, 2, null], watts: [1, 3, null] }),
        batchOf(OTHER, [1, 2], { value: [9, 9] }),
      ],
    }),
  );
  expect(addedRows).toEqual(
    new Map([
      [SENSORS, 2],
      [OTHER, 0],
    ]),
  );
  expect(await readRows(sql, database, SENSORS)).toEqual([
    [1, 1, 1],
    [2, 2, 3],
  ]);
});

test("a duplicate within one batch keeps the first and counts once", async ({ sql, database }) => {
  const { addedRows } = await write(
    sql,
    database,
    fixed({
      addTables: [{ name: SENSORS, columns: [VALUE] }],
      addRows: [batchOf(SENSORS, [1, 1], { value: [1, 2] })],
    }),
  );
  expect(addedRows).toEqual(new Map([[SENSORS, 1]]));
  expect(await readRows(sql, database, SENSORS)).toEqual([[1, 1]]);
});

// Above Postgres's 65,535 bind parameters even at one per point, so binding per point fails.
test("one write stores 70k points", async ({ sql, database }) => {
  const rows = 7_000;
  const time = Array.from({ length: rows }, (_, i) => i);
  const columns = Array.from({ length: 10 }, (_, i) => field(`f${i}`));
  const { addedRows } = await write(
    sql,
    database,
    fixed({
      addTables: [{ name: SENSORS, columns }],
      addRows: [batchOf(SENSORS, time, Object.fromEntries(columns.map((c) => [c.name, time])))],
    }),
  );
  expect(addedRows).toEqual(new Map([[SENSORS, rows]]));
  expect(await countPoints(sql)).toBe(rows * 10);
});

test("a throwing prepare rolls back and is rethrown unchanged", async ({ sql, database }) => {
  const thrown = new Error("refused");
  let runs = 0;
  const writing = write(sql, database, () => {
    // The first run plans a change; the rerun under the schema lock throws.
    if (runs++ > 0) throw thrown;
    return { addTables: [{ name: SENSORS, columns: [VALUE] }] };
  });
  await expect(writing).rejects.toBe(thrown);
  expect(runs).toBe(2);
  expect(await readSchema(sql, database)).toEqual({ tables: [], attributes: [] });
  expect(await countPoints(sql)).toBe(0);
});

test("unknown database", async ({ sql }) => {
  await expect(write(sql, "nope" as DatabaseName, fixed({}))).rejects.toEqual(
    new UnknownDatabaseError("nope"),
  );
});

/** Like Influx: add `value` as float64 unless the table has it, then write it if float64. */
function influxLike(schema: Schema) {
  const column = schema.tables[0]!.columns.find((c) => c.name === VALUE.name);
  if (column && column.type !== VALUE.type) return { refused: true };
  return {
    addTableColumns: new Map(column ? [] : [[SENSORS, [VALUE]]]),
    addRows: [batchOf(SENSORS, [1], { value: [1] })],
    refused: false,
  };
}

test("the rerun sees a column another schema writer added as another type", async ({
  sql,
  database,
}) => {
  await createTable(sql, database, { name: SENSORS, columns: [] });
  let writing!: ReturnType<typeof write<ReturnType<typeof influxLike>>>;
  await sql.begin(async (tx) => {
    await lockDatabase(tx, database, "schema");
    await insertColumns(tx, database, [{ table: SENSORS, column: { ...VALUE, type: "int64" } }]);
    writing = write(sql, database, influxLike);
    await untilBlocked(sql);
  });
  const { plan, addedRows } = await writing;
  expect(plan).toEqual({ refused: true });
  expect(addedRows).toEqual(new Map());
  expect(await countPoints(sql)).toBe(0);
});

test("two writers adding the same column both succeed", async ({ sql, database }) => {
  await createTable(sql, database, { name: SENSORS, columns: [] });
  let writing!: Promise<{ addedRows: Map<TableName, number> }[]>;
  // Both plan the column before either holds the schema lock.
  await sql.begin(async (tx) => {
    await lockDatabase(tx, database, "schema");
    writing = Promise.all([write(sql, database, influxLike), write(sql, database, influxLike)]);
    await untilBlocked(sql, 2);
  });
  const added = (await writing).map(({ addedRows }) => addedRows.get(SENSORS));
  expect(added).toEqual(expect.arrayContaining([0, 1]));
  expect((await readSchema(sql, database)).tables[0]!.columns).toEqual([VALUE]);
});

const TS1 = Temporal.Instant.from("2020-01-01T12:00:00Z");
const TS2 = Temporal.Instant.from("2020-01-01T12:01:00Z");
const TS3 = Temporal.Instant.from("2020-01-01T12:02:00Z");
const ATTR1 = "ATTR1";
const ATTR2 = "ATTR2";
const COLUMNS = [columnFrom(ATTR1), columnFrom(ATTR2), tag("a"), tag("b")];

async function setupTable(sql: SqlClient, database: DatabaseName, ...others: TableName[]) {
  for (const name of [SENSORS, ...others]) {
    await createTable(sql, database, { name, columns: COLUMNS });
  }
}

/** Both tables at once, listed in `batches` order: new rows per table. */
async function writeTables(sql: SqlClient, database: DatabaseName, batches: WriteBatch[]) {
  const { addedRows } = await write(sql, database, () => ({
    addRows: batches,
  }));
  return Object.fromEntries(addedRows);
}

/**
 * Creates the tagless sets and the chunk up front: a writer creating either holds it to commit,
 * which would serialize the race that follows.
 */
async function seedTables(sql: SqlClient, database: DatabaseName, tables: TableName[]) {
  const seed = (table: TableName) =>
    batchOf(table, [TS1.subtract({ seconds: 1 })], { [ATTR2]: [0] });
  await writeTables(sql, database, tables.map(seed));
}

// Ascending and descending, the two meet in the middle: unsorted, they would deadlock.
test("writes of the same rows in opposite orders wait instead of deadlocking", async ({
  sql,
  database,
}) => {
  await setupTable(sql, database);
  await seedTables(sql, database, [SENSORS]);
  const times = Array.from({ length: 4000 }, (_, i) => TS1.add({ seconds: i }));
  const values = times.map((_, i) => i);
  const [a, b] = await Promise.all([
    writeData(sql, database, batchOf(SENSORS, times, { [ATTR1]: values })),
    writeData(
      sql,
      database,
      batchOf(SENSORS, times.toReversed(), { [ATTR1]: values.toReversed() }),
    ),
  ]);
  expect(a + b).toBe(4000);
});

// One writer lists its tables the other way round: locking table by table, they would deadlock.
test("writes into two tables listed in opposite orders don't deadlock", async ({
  sql,
  database,
}) => {
  await setupTable(sql, database, OTHER);
  await seedTables(sql, database, [SENSORS, OTHER]);
  const rounds = 3;
  for (let round = 0; round < rounds; round++) {
    const times = Array.from({ length: 4000 }, (_, i) => TS1.add({ seconds: round * 4000 + i }));
    const values = times.map((_, i) => i);
    const sensors = batchOf(SENSORS, times, { [ATTR1]: values });
    const others = batchOf(OTHER, times, { [ATTR1]: values });
    const outcomes = await Promise.all([
      writeTables(sql, database, [sensors, others]),
      writeTables(sql, database, [others, sensors]),
    ]);
    expect(outcomes).toEqual(
      expect.arrayContaining([
        { sensors: 4000, other: 4000 },
        { sensors: 0, other: 0 },
      ]),
    );
  }
  for (const table of [SENSORS, OTHER]) {
    expect(await readRows(sql, database, table)).toHaveLength(4000 * rounds + 1); // +1: the seed row
  }
});

// Each writer mints the same sets in both tables, in opposite table and row orders.
test("new tag sets minted into two tables at once don't deadlock", async ({ sql, database }) => {
  const rounds = 3;
  const perRound = MAX_TAG_SETS - 1; // The seed takes one.
  for (let round = 0; round < rounds; round++) {
    // New tables each round, to stay within `MAX_TAG_SETS`.
    const [first, second] = [`sensors${round}`, `other${round}`] as [TableName, TableName];
    for (const name of [first, second]) {
      await createTable(sql, database, { name, columns: COLUMNS });
    }
    await seedTables(sql, database, [first, second]);
    const tags = Array.from({ length: perRound }, (_, i) => ({ a: `${i}` }));
    const times = tags.map(() => TS1);
    const values = tags.map((_, i) => i);
    const batch = (table: TableName, reversed: boolean) =>
      reversed
        ? batchOf(table, times, { [ATTR1]: values.toReversed() }, tags.toReversed())
        : batchOf(table, times, { [ATTR1]: values }, tags);
    const outcomes = await Promise.all([
      writeTables(sql, database, [batch(first, false), batch(second, false)]),
      writeTables(sql, database, [batch(second, true), batch(first, true)]),
    ]);
    expect(outcomes).toEqual(
      expect.arrayContaining([
        { [first]: perRound, [second]: perRound },
        { [first]: 0, [second]: 0 },
      ]),
    );
    for (const table of [first, second]) {
      const sets = (await tagSetsOf(sql, database, table)).map((set) => JSON.stringify(set));
      expect(sets).toHaveLength(perRound + 1);
      expect(new Set(sets).size).toBe(sets.length);
    }
  }
});

// A row is a time and a tag set: one timestamp under two sets is two rows.
test("each tag set of a batch is created once, a shorter one apart from its superset", async ({
  sql,
  database,
}) => {
  await setupTable(sql, database);
  const batch = batchOf(SENSORS, [TS1, TS1, TS2, TS3, TS3], { [ATTR1]: [1, 2, 3, 4, 5] }, [
    { a: "1" },
    { a: "2" },
    TAGLESS,
    { a: "1", b: "2" },
    { a: "1" },
  ]);
  expect(await writeData(sql, database, batch)).toBe(5);
  const sets = await tagSetsOf(sql, database, SENSORS);
  expect(sets).toHaveLength(4);
  expect(sets).toEqual(
    expect.arrayContaining([{ a: "1" }, { a: "2" }, TAGLESS, { a: "1", b: "2" }]),
  );
});

// A set that resolves but answers empty reads like one never written.
test("a tag set no point landed under is not created", async ({ sql, database }) => {
  await setupTable(sql, database);
  const sparse = batchOf(SENSORS, [TS1, TS2], { [ATTR1]: [1, null] }, [{ a: "1" }, { a: "2" }]);
  expect(await writeData(sql, database, sparse)).toBe(1);
  const allNull = batchOf(SENSORS, [TS3], { [ATTR1]: [null] }, [{ a: "3" }]);
  expect(await writeData(sql, database, allNull)).toBe(0);
  expect(await tagSetsOf(sql, database, SENSORS)).toEqual([{ a: "1" }]);
});

test("rows needing new tag sets beyond the limit are refused, the others stored", async ({
  sql,
  database,
}) => {
  await setupTable(sql, database, OTHER);
  const stored = Array.from({ length: MAX_TAG_SETS - 1 }, (_, i) => ({ a: `${i}` }));
  const values = stored.map((_, i) => i);
  await writeData(sql, database, batchOf(SENSORS, values, { [ATTR1]: values }, stored));

  // Two new sets would exceed the limit by one: both are refused.
  const newSets = [{ a: "0" }, { a: "new1" }, { a: "new2" }];
  const { addedRows, wouldExceedTagSetLimit } = await write(
    sql,
    database,
    fixed({
      addRows: [
        batchOf(SENSORS, [TS1, TS1, TS1], { [ATTR1]: [1, 2, 3] }, newSets),
        batchOf(OTHER, [TS1], { [ATTR1]: [1] }, [{ a: "new" }]),
      ],
    }),
  );
  expect(wouldExceedTagSetLimit).toEqual(new Set([SENSORS]));
  expect(addedRows).toEqual(
    new Map([
      [SENSORS, 1],
      [OTHER, 1],
    ]),
  );
  expect(await tagSetsOf(sql, database, SENSORS)).toHaveLength(MAX_TAG_SETS - 1);

  // Exactly `MAX_TAG_SETS` is allowed.
  const last = batchOf(SENSORS, [TS2], { [ATTR1]: [1] }, [{ a: "new1" }]);
  expect(await writeData(sql, database, last)).toBe(1);
  expect(await tagSetsOf(sql, database, SENSORS)).toHaveLength(MAX_TAG_SETS);
  expect(await readRows(sql, database, SENSORS)).toHaveLength(MAX_TAG_SETS + 1);
});

test("stores microsecond timestamps", async ({ sql, database }) => {
  await setupTable(sql, database);
  const instant = Temporal.Instant.from("2020-01-01T12:00:00.123456Z");
  await writeData(sql, database, batchOf(SENSORS, [instant], { [ATTR1]: [21.5], [ATTR2]: [null] }));
  expect(await readRows(sql, database, SENSORS)).toEqual([
    [1_577_880_000_123_456, null, null, 21.5, null],
  ]);
});
