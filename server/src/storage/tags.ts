import assert from "node:assert/strict";
import { UnknownDatabaseError, UnknownTableError } from "#errors.ts";
import {
  TAGLESS,
  type ColumnName,
  type DatabaseName,
  type ListOptions,
  type Page,
  type TableName,
  type TagSet,
} from "#types.ts";
import type { Sql } from "./client.ts";
import { keyset, toPage } from "./cursor.ts";
import { databaseId } from "./databases.ts";
import type { TagFilter } from "./query/types.ts";
import { requireColumn, requireTable } from "./tables.ts";
import type { TableId, TagSetId } from "./types.ts";

export type TagSetRow = { id: TagSetId; tags: TagSet };

/**
 * The `UNIQUE (table_id, tags)` btree refuses entries over 2704 B. Measured as JSON text, the
 * margin covers the byte or so jsonb takes more per tag.
 */
export const MAX_TAG_SET_BYTES = 2048;

export function isTagSetTooLarge(tags: TagSet): boolean {
  return Buffer.byteLength(JSON.stringify(tags)) > MAX_TAG_SET_BYTES;
}

/** `{b:"2",a:"1"}` and `{a:"1",b:"2"}` are one set and one key. */
function tagSetKey(tags: TagSet): string {
  const keys = Object.keys(tags).sort();
  return JSON.stringify(keys.map((key) => [key, tags[key]]));
}

/**
 * The distinct tag sets of `rows` rows, in first-appearance order. Row `i` has `sets[setIndex[i]]`.
 * No tags: one tagless set. Trusts its input; `write` validates it.
 */
export function encodeTagSets(
  tags: TagSet[] | undefined,
  rows: number,
): { sets: TagSet[]; setIndex: number[] } {
  if (tags === undefined) {
    return { sets: [TAGLESS], setIndex: Array.from({ length: rows }, () => 0) };
  }

  const sets: TagSet[] = [];
  const indexByKey = new Map<string, number>();
  const setIndex: number[] = [];
  for (const set of tags) {
    const key = tagSetKey(set);
    let index = indexByKey.get(key);
    if (index === undefined) {
      index = sets.length;
      sets.push(set);
      indexByKey.set(key, index);
    }
    setIndex.push(index);
  }
  return { sets, setIndex };
}

/**
 * Ids in input order, undefined where no such set exists. `WITH ORDINALITY` keeps the order and
 * jsonb equality ignores key order, so the rows need no mapping back.
 */
async function resolveTagSets(
  sql: Sql,
  tableIds: TableId[],
  sets: TagSet[],
): Promise<(TagSetId | undefined)[]> {
  const rows = await sql<{ id: TagSetId | null }[]>`
    SELECT ts.id
    FROM unnest(
      ${tableIds}::int8[],
      ${sets.map((set) => sql.json(set))}::jsonb[]
    ) WITH ORDINALITY u(table_id, tags, ord)
    LEFT JOIN tag_sets ts ON ts.table_id = u.table_id AND ts.tags = u.tags
    ORDER BY u.ord
  `;
  return rows.map((row) => row.id ?? undefined);
}

/**
 * Ids in input order; creates the misses.
 *
 * No `ON CONFLICT DO UPDATE`: it would lock every set the batch names until commit, so two writers
 * on the same sensors would serialise. Read committed re-snapshots per statement, so a second
 * read sees the sets a racing writer minted.
 */
export async function ensureTagSets(
  sql: Sql,
  tableIds: TableId[],
  sets: TagSet[],
): Promise<TagSetId[]> {
  const ids = await resolveTagSets(sql, tableIds, sets);
  const missing = sets.flatMap((_, i) => (ids[i] === undefined ? [i] : []));
  if (missing.length === 0) return ids as TagSetId[];

  // `DO NOTHING` still waits on a conflicting row's writer, so two batches minting the same sets
  // in their own row orders could deadlock. Sorted, every writer takes them in the same order.
  const inserted = await sql<(TagSetRow & { table_id: TableId })[]>`
    INSERT INTO tag_sets (table_id, tags)
    SELECT table_id, tags
    FROM unnest(
      ${missing.map((i) => tableIds[i]!)}::int8[],
      ${missing.map((i) => sql.json(sets[i]!))}::jsonb[]
    ) AS u(table_id, tags)
    ORDER BY table_id, tags::text
    ON CONFLICT DO NOTHING
    RETURNING id, table_id, tags
  `;
  const key = (tableId: number, tags: TagSet) => `${tableId}:${tagSetKey(tags)}`;
  const minted = new Map(inserted.map((row) => [key(row.table_id, row.tags), row.id]));
  for (const i of missing) ids[i] = minted.get(key(tableIds[i]!, sets[i]!));

  // A racing writer minted the rest.
  const raced = missing.filter((i) => ids[i] === undefined);
  if (raced.length > 0) {
    const found = await resolveTagSets(
      sql,
      raced.map((i) => tableIds[i]!),
      raced.map((i) => sets[i]!),
    );
    raced.forEach((i, j) => (ids[i] = found[j]));
  }
  assert(!ids.includes(undefined), "Tag sets left unresolved");
  return ids as TagSetId[];
}

/**
 * The table's tag sets matching `filter`, by id. Each entry matches any of its values, entries
 * `AND`ed; `@> ANY` uses the `jsonb_path_ops` GIN index. Other tag columns stay free, so `{}`
 * matches every set.
 */
export async function matchTagSets(
  sql: Sql,
  database: DatabaseName,
  table: TableName,
  filter: TagFilter,
): Promise<TagSetRow[]> {
  let where = sql`table_id = (
    SELECT id FROM tables WHERE database_id = ${databaseId(sql, database)} AND name = ${table}
  )`;
  for (const [key, value] of Object.entries(filter)) {
    const sets = [value].flat().map((one) => ({ [key]: one }));
    where = sql`${where} AND tags @> ANY(${sets.map((set) => sql.json(set))}::jsonb[])`;
  }

  return sql<TagSetRow[]>`SELECT id, tags FROM tag_sets WHERE ${where} ORDER BY id`;
}

/**
 * Each tag column with its distinct values in byte order. Driven from `databases`, so an unknown
 * database yields no row, an unknown table one with `id` NULL, a table without tags one with key NULL.
 */
export async function listTags(
  sql: Sql,
  database: DatabaseName,
  table: TableName,
): Promise<Record<ColumnName, string[]>> {
  const rows = await sql<{ id: TableId | null; key: ColumnName | null; vals: string[] }[]>`
    SELECT t.id, e.key, array_agg(DISTINCT e.value COLLATE "C" ORDER BY e.value COLLATE "C") AS vals
    FROM databases d
    LEFT JOIN tables t ON t.database_id = d.id AND t.name = ${table}
    LEFT JOIN tag_sets ts ON ts.table_id = t.id
    LEFT JOIN LATERAL jsonb_each_text(ts.tags) AS e ON true
    WHERE d.name = ${database}
    GROUP BY t.id, e.key
  `;
  const [first] = rows;
  if (!first) throw new UnknownDatabaseError(database);
  if (first.id === null) throw new UnknownTableError(table);
  return Object.fromEntries(rows.flatMap((row) => (row.key === null ? [] : [[row.key, row.vals]])));
}

/**
 * The distinct values of the tag column in byte order. Resolved first: a page filter would drop a
 * sentinel row telling the errors apart.
 */
export async function listTagValues(
  sql: Sql,
  database: DatabaseName,
  table: TableName,
  column: ColumnName,
  options: ListOptions,
): Promise<Page<string>> {
  const resolved = await requireTable(sql, database, table);
  requireColumn(resolved, table, column, "tag");
  const value = sql`(tags->>${column}) COLLATE "C"`;
  const { after, limit } = keyset(sql, value, options);
  const rows = await sql<{ value: string }[]>`
    SELECT DISTINCT ${value} AS value
    FROM tag_sets
    WHERE table_id = ${resolved.tableId} AND tags ? ${column} AND ${after}
    ORDER BY 1
    ${limit}
  `;
  return toPage(
    rows.map((row) => row.value),
    options.limit,
    (v) => v,
  );
}
