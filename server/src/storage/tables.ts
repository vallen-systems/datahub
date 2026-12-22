import type { PendingQuery } from "postgres";
import { parsePreAggregateFn } from "#aggregation.ts";
import { ColumnKindError, UnknownColumnError, UnknownTableError } from "#errors.ts";
import type {
  Attribute,
  AttributeName,
  Column,
  ColumnName,
  Display,
  FieldType,
  DatabaseName,
  ListOptions,
  Page,
  Table,
  TableName,
  TableSummary,
} from "#types.ts";
import type { Sql, SqlClient } from "./client.ts";
import { keyset, toPage } from "./cursor.ts";
import { databaseId, deletePoints, lockDatabase, requireDatabase } from "./databases.ts";
import type { ColumnId, Schema, TableId } from "./types.ts";

export type ResolvedColumn = { column: Column; columnId: ColumnId };
export type ResolvedTable = {
  tableId: TableId;
  table: Table;
  columns: Map<ColumnName, ResolvedColumn>;
};

export function requireColumn<K extends Column["kind"]>(
  { table, columns }: ResolvedTable,
  name: ColumnName,
  kind: K,
): ResolvedColumn & { column: Extract<Column, { kind: K }> } {
  const resolved = columns.get(name);
  if (!resolved) throw new UnknownColumnError(table.name, name);
  if (resolved.column.kind !== kind) throw new ColumnKindError(table.name, name, kind);
  return resolved as ResolvedColumn & { column: Extract<Column, { kind: K }> };
}

type ColumnRow = {
  id: ColumnId;
  name: ColumnName;
  unit: string | null;
  description: string | null;
  preAggregateFn: string | null;
  attribute: AttributeName | null;
} & ({ kind: "tag"; type: "string" } | { kind: "field"; type: FieldType });

type TableRow = {
  id: TableId;
  name: TableName;
  title: string | null;
  description: string | null;
  properties: string[] | null;
  columns: ColumnRow[];
};

type AttributeRow = {
  name: AttributeName;
  type: FieldType;
  unit: string | null;
  description: string | null;
  display: Display | null;
};

function toColumn(row: ColumnRow): Column {
  const description = row.description ?? undefined;
  const attribute = row.attribute ?? undefined;
  return row.kind === "tag"
    ? { kind: "tag", name: row.name, type: "string", description, attribute }
    : {
        kind: "field",
        name: row.name,
        type: row.type,
        unit: row.unit ?? undefined,
        description,
        preAggregateFn: parsePreAggregateFn(row.preAggregateFn),
        attribute,
      };
}

function toSummary(row: Pick<TableRow, "name" | "title" | "description">): TableSummary {
  return {
    name: row.name,
    title: row.title ?? undefined,
    description: row.description ?? undefined,
  };
}

function toResolved(row: TableRow): ResolvedTable {
  const columns = row.columns.map((c) => ({ column: toColumn(c), columnId: c.id }));
  return {
    tableId: row.id,
    table: {
      ...toSummary(row),
      properties: row.properties ?? undefined,
      columns: columns.map(({ column }) => column),
    },
    columns: new Map(columns.map((c) => [c.column.name, c])),
  };
}

function toAttribute(row: AttributeRow): Attribute {
  return {
    name: row.name,
    type: row.type,
    unit: row.unit ?? undefined,
    description: row.description ?? undefined,
    display: row.display ?? undefined,
  };
}

/** The database's tables in name order, or just `tables`, with their columns in declaration order. */
function selectTables(
  sql: Sql,
  database: DatabaseName,
  tables?: TableName[],
): PendingQuery<TableRow[]> {
  return sql<TableRow[]>`
    SELECT
      t.id,
      t.name,
      t.title,
      t.description,
      t.properties,
      COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'id', c.id,
              'kind', c.kind,
              'name', c.name,
              'type', c.type,
              'unit', c.unit,
              'description', c.description,
              'preAggregateFn', c.pre_aggregate_fn,
              'attribute', ct.name
            )
            ORDER BY c.id
          )
          FROM columns c
          LEFT JOIN attributes ct ON ct.id = c.attribute_id
          WHERE c.table_id = t.id
        ),
        '[]'::jsonb
      ) AS columns
    FROM tables t
    WHERE t.database_id = ${databaseId(sql, database)}
      ${tables === undefined ? sql`` : sql`AND t.name = ANY(${tables}::text[])`}
    ORDER BY t.name
  `;
}

/** The database's attributes in name order. */
function selectAttributes(sql: Sql, database: DatabaseName): PendingQuery<AttributeRow[]> {
  return sql<AttributeRow[]>`
    SELECT name, type, unit, description, display
    FROM attributes
    WHERE database_id = ${databaseId(sql, database)}
    ORDER BY name
  `;
}

/**
 * The whole database, no lock; an unknown database reads as empty. Tables are read before
 * attributes on one connection, so every column's attribute is in the read.
 */
export async function getSchema(sql: Sql, database: DatabaseName): Promise<Schema> {
  const [tableRows, attributeRows] = await sql.batch([
    selectTables(sql, database),
    selectAttributes(sql, database),
  ]);
  return {
    tables: tableRows.map((row) => toResolved(row).table),
    attributes: attributeRows.map(toAttribute),
  };
}

/** A page of the database's tables in name order, without their columns. */
export async function listTables(
  sql: Sql,
  database: DatabaseName,
  options: ListOptions,
): Promise<Page<TableSummary>> {
  const { after, limit } = keyset(sql, sql`name`, options);
  const rows = await sql<Pick<TableRow, "name" | "title" | "description">[]>`
    SELECT name, title, description
    FROM tables
    WHERE database_id = ${databaseId(sql, database)} AND ${after}
    ORDER BY name
    ${limit}
  `;
  if (rows.length === 0) await requireDatabase(sql, database);
  return toPage(rows.map(toSummary), options.limit, (table) => table.name);
}

/** Those of `tables` that exist, by name. */
export async function resolveTables(
  sql: Sql,
  database: DatabaseName,
  tables: TableName[],
): Promise<Map<TableName, ResolvedTable>> {
  if (tables.length === 0) return new Map();
  const rows = await selectTables(sql, database, tables);
  return new Map(rows.map((row) => [row.name, toResolved(row)]));
}

/** Throws `UnknownTableError`, or `UnknownDatabaseError` for an unknown database. */
export async function requireTable(
  sql: Sql,
  database: DatabaseName,
  table: TableName,
): Promise<ResolvedTable> {
  const resolved = (await resolveTables(sql, database, [table])).get(table);
  if (resolved) return resolved;
  await requireDatabase(sql, database);
  throw new UnknownTableError(table);
}

export async function getTable(sql: Sql, database: DatabaseName, table: TableName): Promise<Table> {
  return (await requireTable(sql, database, table)).table;
}

/** Cascades to its columns and tag sets; attributes stay. */
export async function deleteTable(
  sql: SqlClient,
  database: DatabaseName,
  table: TableName,
): Promise<void> {
  await sql.begin(async (tx) => {
    await lockDatabase(tx, database, "delete");
    await deletePoints(tx, database, table);
    const rows = await tx`
      DELETE FROM tables WHERE database_id = ${databaseId(tx, database)} AND name = ${table}
      RETURNING id
    `;
    if (rows.length === 0) throw new UnknownTableError(table);
  });
}
