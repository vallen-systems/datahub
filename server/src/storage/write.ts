import assert from "node:assert/strict";
import {
  ColumnLimitError,
  DuplicateAttributeError,
  DuplicateColumnError,
  DuplicateTableError,
  TableLimitError,
  UnknownAttributeError,
  UnknownTableError,
} from "#errors.ts";
import type {
  Attribute,
  Column,
  ColumnName,
  DatabaseName,
  EpochMicroseconds,
  Table,
  TableName,
  TagSet,
} from "#types.ts";
import type { SqlClient, TransactionSql } from "./client.ts";
import { databaseId, lockDatabase, type LockMode } from "./databases.ts";
import { readSchema, resolveTables, type ResolvedTable } from "./tables.ts";
import { encodeTagSets, ensureTagSets, type TableTagSet } from "./tags.ts";
import type { ColumnId, Schema, TagSetId } from "./types.ts";

export type WriteBatch = {
  table: TableName;
  time: EpochMicroseconds[];
  /** Absent: every row is tagless. */
  tags?: TagSet[];
  /** `null` stores nothing. */
  fields: Map<ColumnName, (number | null)[]>;
};

/** A diff, applied in field order. The route adds its own fields (e.g. `report`). */
export type WritePlan = {
  addAttributes?: Attribute[];
  addTables?: Table[];
  /** Appended to existing tables or ones in `addTables`. */
  addTableColumns?: Map<TableName, Column[]>;
  /** A `(time, tag set, column)` already stored is skipped; within a batch the first wins. */
  addRows?: WriteBatch[];
};

export type WriteResult<P extends WritePlan> = {
  plan: P;
  addedRows: Map<TableName, number>;
  /** Tables whose new tag sets would exceed `MAX_TAG_SETS`; rows under those are not stored. */
  wouldExceedTagSetLimit: Set<TableName>;
};

function changesSchema(plan: WritePlan): boolean {
  return (
    (plan.addAttributes?.length ?? 0) + (plan.addTables?.length ?? 0) > 0 ||
    (plan.addTableColumns?.size ?? 0) > 0
  );
}

/** Per database: keeps the catalog and the Grafana table picker small. */
export const MAX_TABLES = 1_000;

/** Per table, tags and fields: with `MAX_TAG_SETS`, bounds the series per table. */
export const MAX_COLUMNS = 256;

/**
 * Pure: the problems of `plan` against `schema`. Duplicate and unknown names and exceeded limits are
 * the named errors; anything else is a route bug, left to plain Errors and the database's constraints.
 */
export function checkPlan(database: DatabaseName, schema: Schema, plan: WritePlan): void {
  const attributes = new Set<string>(schema.attributes.map((a) => a.name));
  const tables = new Map(
    schema.tables.map((t) => [t.name as string, new Map(t.columns.map((c) => [c.name, c]))]),
  );
  const addColumns = (table: TableName, columns: Column[]) => {
    const names = tables.get(table)!;
    for (const column of columns) {
      if (names.has(column.name)) throw new DuplicateColumnError(table, column.name);
      if (column.attribute !== undefined && !attributes.has(column.attribute)) {
        throw new UnknownAttributeError(column.attribute);
      }
      names.set(column.name, column);
    }
    if (columns.length > 0 && names.size > MAX_COLUMNS) {
      throw new ColumnLimitError(table, MAX_COLUMNS);
    }
  };

  for (const { name } of plan.addAttributes ?? []) {
    if (attributes.has(name)) throw new DuplicateAttributeError(name);
    attributes.add(name);
  }
  for (const { name, columns } of plan.addTables ?? []) {
    if (tables.has(name)) throw new DuplicateTableError(name);
    tables.set(name, new Map());
    if (tables.size > MAX_TABLES) throw new TableLimitError(database, MAX_TABLES);
    addColumns(name, columns);
  }
  for (const [name, columns] of plan.addTableColumns ?? []) {
    if (!tables.has(name)) throw new UnknownTableError(name);
    addColumns(name, columns);
  }
  const written = new Set<string>();
  for (const { table, time, tags, fields } of plan.addRows ?? []) {
    const columns = tables.get(table);
    assert(columns, `Plan writes unknown table ${table}`);
    assert(!written.has(table), `Second batch for table ${table}`);
    written.add(table);
    assert(
      tags === undefined || tags.length === time.length,
      `Tag sets (${tags?.length}) do not match rows (${time.length})`,
    );
    for (const set of tags ?? []) {
      for (const [key, tag] of Object.entries(set)) {
        assert(
          columns.get(key as ColumnName)?.kind === "tag",
          `Plan names unknown tag ${table}/${key}`,
        );
        // A key's presence is identity, so "" would be a second spelling of the set without it.
        assert(tag !== "", `Tag ${key} has an empty value`);
      }
    }
    for (const [name, values] of fields) {
      assert(columns.get(name)?.kind === "field", `Plan names unknown field ${table}/${name}`);
      assert(
        values.length === time.length,
        `Field ${name} has ${values.length} values for ${time.length} times`,
      );
    }
  }
}

/**
 * The checked plan of `prepare`. `prepare` is pure and may run twice: a plan that changes the
 * schema is made again on `reread()`, which the caller takes under the schema lock.
 */
export async function planWrite<P extends WritePlan>(
  database: DatabaseName,
  schema: Schema,
  reread: () => Promise<Schema>,
  prepare: (schema: Schema) => P,
): Promise<P> {
  let plan = prepare(schema);
  if (changesSchema(plan)) {
    schema = await reread();
    plan = prepare(schema);
  }
  checkPlan(database, schema, plan);
  return plan;
}

/** One data INSERT for every batch, its tag sets minted first; new rows per batch table. */
async function insertRows(
  tx: TransactionSql,
  batches: WriteBatch[],
  tables: Map<TableName, ResolvedTable>,
): Promise<Omit<WriteResult<WritePlan>, "plan">> {
  const addedRows = new Map<TableName, number>();
  const time: EpochMicroseconds[] = [];
  const value: number[] = [];
  const columnId: ColumnId[] = [];
  const setIndex: number[] = [];
  const sets: TableTagSet[] = [];
  const setTables: TableName[] = [];

  for (const batch of batches) {
    const table = tables.get(batch.table)!;
    addedRows.set(batch.table, 0);
    const batchSets = encodeTagSets(batch.tags, batch.time.length);
    // Batch set index → index into `sets`, taken at a set's first point, so a set without points
    // is never minted.
    const setPos: (number | undefined)[] = [];
    for (const [name, values] of batch.fields) {
      const id = table.columns.get(name)!.columnId;
      for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (v == null) continue;
        const local = batchSets.setIndex[i]!;
        let pos = setPos[local];
        if (pos === undefined) {
          pos = setPos[local] = sets.length;
          sets.push({ tableId: table.tableId, tags: batchSets.sets[local]! });
          setTables.push(batch.table);
        }
        time.push(batch.time[i]!);
        value.push(v);
        columnId.push(id);
        setIndex.push(pos);
      }
    }
  }
  const wouldExceedTagSetLimit = new Set<TableName>();
  if (time.length === 0) return { addedRows, wouldExceedTagSetLimit };

  const setIds = await ensureTagSets(tx, sets);
  const tableOf = new Map<TagSetId, TableName>();
  for (const [i, id] of setIds.entries()) {
    if (id === undefined) wouldExceedTagSetLimit.add(setTables[i]!);
    else tableOf.set(id, setTables[i]!);
  }
  // Writers insert in one key order, so shared keys make them wait, not deadlock.
  // Time first also orders chunk creation; ord keeps the first of in-batch duplicates.
  // A row is a time and a tag set, so one timestamp under two sets counts as two rows.
  const counts = await tx<{ tag_set_id: TagSetId; rows: number }[]>`
    WITH inserted AS (
      INSERT INTO data (time, value, column_id, tag_set_id)
      SELECT 'epoch'::timestamptz + t * INTERVAL '1 microsecond', v, c, s
      FROM unnest(
        ${time}::int8[],
        ${value}::float8[],
        ${columnId}::int8[],
        ${setIndex.map((i) => setIds[i] ?? null)}::int8[]
      ) WITH ORDINALITY AS u(t, v, c, s, ord)
      -- NULL: a refused new set.
      WHERE s IS NOT NULL
      ORDER BY t, s, c, ord
      ON CONFLICT DO NOTHING
      RETURNING time, tag_set_id
    )
    SELECT tag_set_id, count(DISTINCT time)::int AS rows
    FROM inserted
    GROUP BY tag_set_id
  `;
  for (const row of counts) {
    const name = tableOf.get(row.tag_set_id);
    assert(name !== undefined, `Rows inserted for unknown tag set ${row.tag_set_id}`);
    addedRows.set(name, addedRows.get(name)! + row.rows);
  }
  return { addedRows, wouldExceedTagSetLimit };
}

/** Callers hold the schema lock. */
async function insertAttributes(
  tx: TransactionSql,
  database: DatabaseName,
  attributes: Attribute[],
): Promise<void> {
  await tx`
    INSERT INTO attributes (database_id, name, type, unit, description, display)
    SELECT ${databaseId(tx, database)}, u.name, u.type, u.unit, u.description, u.display
    FROM jsonb_to_recordset(${tx.json(attributes)}) AS u(
      name text, type column_type, unit text, description text, display jsonb
    )
  `;
}

/**
 * Append each column to its table, by name, in input order; the count inserted. Callers hold the
 * schema lock and check the count: an unknown table or attribute drops its row.
 */
export async function insertColumns(
  tx: TransactionSql,
  database: DatabaseName,
  columns: { table: TableName; column: Column }[],
): Promise<number> {
  const input = columns.map(({ table, column }, ord) => ({ ...column, tableName: table, ord }));
  // Trimmed, '' as NULL: otherwise " °C" and "°C" would read as two units.
  const { count } = await tx`
    INSERT INTO columns (
      table_id, name, kind, type, unit, description, attribute_id, pre_aggregate_fn
    )
    SELECT
      t.id, u.name, u.kind, u.type, NULLIF(trim(u.unit), ''),
      NULLIF(trim(u.description), ''), a.id, u."preAggregateFn"
    FROM jsonb_to_recordset(${tx.json(input)}) AS u(
      ord int, "tableName" text, name text, kind column_kind, type column_type, unit text,
      description text, attribute text, "preAggregateFn" text
    )
    JOIN tables t ON t.database_id = ${databaseId(tx, database)} AND t.name = u."tableName"
    LEFT JOIN attributes a ON a.database_id = t.database_id AND a.name = u.attribute
    WHERE u.attribute IS NULL OR a.id IS NOT NULL
    -- ORDER BY ord: ids, and so the column order, follow the input order.
    ORDER BY u.ord
  `;
  return count;
}

/** The table rows alone, no columns. Callers hold the schema lock. */
async function insertTables(
  tx: TransactionSql,
  database: DatabaseName,
  tables: Table[],
): Promise<void> {
  await tx`
    INSERT INTO tables (database_id, name, title, description, properties)
    SELECT ${databaseId(tx, database)}, u.name, u.title, u.description, u.properties
    FROM jsonb_to_recordset(${tx.json(tables)}) AS u(
      name text, title text, description text, properties text[]
    )
  `;
}

/** One round trip. */
async function insertSchema(
  tx: TransactionSql,
  database: DatabaseName,
  plan: WritePlan,
): Promise<void> {
  const attributes = plan.addAttributes ?? [];
  const added = plan.addTables ?? [];
  const columns = [
    ...added.flatMap((t) => t.columns.map((column) => ({ table: t.name, column }))),
    ...[...(plan.addTableColumns ?? [])].flatMap(([table, cs]) =>
      cs.map((column) => ({ table, column })),
    ),
  ];

  // By name, so the columns can join tables inserted earlier in the same pipeline.
  const [, , inserted] = await Promise.all([
    attributes.length > 0 ? insertAttributes(tx, database, attributes) : undefined,
    added.length > 0 ? insertTables(tx, database, added) : undefined,
    columns.length > 0 ? insertColumns(tx, database, columns) : 0,
  ]);
  assert(inserted === columns.length, `Inserted ${inserted} of ${columns.length} columns`);
}

/** Run `prepare` on the whole schema and store its plan, in one transaction. See `planWrite`. */
export async function write<P extends WritePlan>(
  sql: SqlClient,
  database: DatabaseName,
  prepare: (schema: Schema) => P,
): Promise<WriteResult<P>> {
  return sql.begin(async (tx) => {
    // Pipelined: the reads queue behind the lock.
    const read = async (mode: LockMode) =>
      (await Promise.all([lockDatabase(tx, database, mode), readSchema(tx, database)]))[1];

    // A stale first read is safe: the schema only grows, as deletes wait on the write lock.
    // Nothing is inserted before the schema lock, so waiting on it can't deadlock.
    const plan = await planWrite(database, await read("write"), () => read("schema"), prepare);

    await insertSchema(tx, database, plan);
    const batches = plan.addRows ?? [];
    const tables = await resolveTables(
      tx,
      database,
      batches.map((b) => b.table),
    );
    return { plan, ...(await insertRows(tx, batches, tables)) };
  });
}
