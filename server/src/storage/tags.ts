import assert from "node:assert/strict";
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
export type TableTagSet = { tableId: TableId; tags: TagSet };

/**
 * The `UNIQUE (table_id, tags)` btree refuses entries over 2704 B. Measured as JSON text, the
 * margin covers the byte or so jsonb takes more per tag.
 */
export const MAX_TAG_SET_BYTES = 2048;

/** Per table, as the query's `MAX_FIELDS`: one aggregate broken out by every tag set fits. */
export const MAX_TAG_SETS = 1_000;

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
async function resolveTagSets(sql: Sql, sets: TableTagSet[]): Promise<(TagSetId | undefined)[]> {
  const rows = await sql<{ id: TagSetId | null }[]>`
    SELECT ts.id
    FROM unnest(
      ${sets.map((set) => set.tableId)}::int8[],
      ${sets.map((set) => sql.json(set.tags))}::jsonb[]
    ) WITH ORDINALITY u(table_id, tags, ord)
    LEFT JOIN tag_sets ts ON ts.table_id = u.table_id AND ts.tags = u.tags
    ORDER BY u.ord
  `;
  return rows.map((row) => row.id ?? undefined);
}

/** The tables whose sets would exceed `MAX_TAG_SETS` after `adding` new ones. */
async function wouldExceedLimit(sql: Sql, adding: TableTagSet[]): Promise<Set<TableId>> {
  const added = new Map<TableId, number>();
  for (const { tableId } of adding) added.set(tableId, (added.get(tableId) ?? 0) + 1);
  const rows = await sql<{ table_id: TableId; count: number }[]>`
    SELECT table_id, count(*)::int AS count
    FROM tag_sets
    WHERE table_id = ANY(${[...added.keys()]}::int8[])
    GROUP BY table_id
  `;
  const stored = new Map(rows.map((row) => [row.table_id, row.count]));
  return new Set(
    [...added]
      .filter(([id, count]) => (stored.get(id) ?? 0) + count > MAX_TAG_SETS)
      .map(([id]) => id),
  );
}

/**
 * Ids in input order; creates the misses, but leaves a table's misses undefined if they would make
 * it exceed `MAX_TAG_SETS`.
 *
 * No `ON CONFLICT DO UPDATE`: it would lock every set the batch names until commit, so two writers
 * on the same sensors would serialise. Read committed re-snapshots per statement, so a second
 * read sees the sets a racing writer minted. Racing writers count without each other's sets, so
 * the limit is soft.
 */
export async function ensureTagSets(
  sql: Sql,
  sets: TableTagSet[],
): Promise<(TagSetId | undefined)[]> {
  const ids = await resolveTagSets(sql, sets);
  const unresolved = ids.flatMap((id, i) => (id === undefined ? [i] : []));
  if (unresolved.length === 0) return ids;
  const refused = await wouldExceedLimit(
    sql,
    unresolved.map((i) => sets[i]!),
  );
  const missing = unresolved.filter((i) => !refused.has(sets[i]!.tableId));
  if (missing.length === 0) return ids;

  // `DO NOTHING` still waits on a conflicting row's writer, so two batches minting the same sets
  // in their own row orders could deadlock. Sorted, every writer takes them in the same order.
  const inserted = await sql<(TagSetRow & { table_id: TableId })[]>`
    INSERT INTO tag_sets (table_id, tags)
    SELECT table_id, tags
    FROM unnest(
      ${missing.map((i) => sets[i]!.tableId)}::int8[],
      ${missing.map((i) => sql.json(sets[i]!.tags))}::jsonb[]
    ) AS u(table_id, tags)
    ORDER BY table_id, tags::text
    ON CONFLICT DO NOTHING
    RETURNING id, table_id, tags
  `;
  const key = (tableId: number, tags: TagSet) => `${tableId}:${tagSetKey(tags)}`;
  const minted = new Map(inserted.map((row) => [key(row.table_id, row.tags), row.id]));
  for (const i of missing) ids[i] = minted.get(key(sets[i]!.tableId, sets[i]!.tags));

  // A racing writer minted the rest.
  const raced = missing.filter((i) => ids[i] === undefined);
  if (raced.length > 0) {
    const found = await resolveTagSets(
      sql,
      raced.map((i) => sets[i]!),
    );
    raced.forEach((i, j) => (ids[i] = found[j]));
  }
  assert(
    missing.every((i) => ids[i] !== undefined),
    "Tag sets left unresolved",
  );
  return ids;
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

/** The distinct values of the tag column in byte order. */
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
