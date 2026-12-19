import { expect } from "vitest";
import {
  ColumnKindError,
  UnknownColumnError,
  UnknownDatabaseError,
  UnknownTableError,
} from "#errors.ts";
import { field, tag } from "#test-utils.ts";
import {
  TAGLESS,
  type ColumnName,
  type DatabaseName,
  type TableName,
  type TagSet,
} from "#types.ts";
import type { SqlClient } from "./client.ts";
import type { TagFilter } from "./query/types.ts";
import { encodeTagSets, listTags, listTagValues, matchTagSets } from "./tags.ts";
import {
  batchOf,
  createTable,
  fetchAllPages,
  tagSetsOf,
  test,
  writeData,
} from "./test-utils/index.ts";

const TABLE = "sensors" as TableName;

/** A table tagged by `sensor` and `line`; each of `sets` gets one point, so each is minted. */
async function writeSets(sql: SqlClient, database: DatabaseName, sets: TagSet[]) {
  await createTable(sql, database, {
    name: TABLE,
    columns: [tag("sensor"), tag("line"), field("value")],
  });
  await writeData(
    sql,
    database,
    batchOf(
      TABLE,
      sets.map(() => 1),
      { value: sets.map(() => 1) },
      sets,
    ),
  );
}

test("no tags encodes one tagless set every row points at", () => {
  expect(encodeTagSets(undefined, 2)).toEqual({ sets: [{}], setIndex: [0, 0] });
});

test("equal tag sets share one set, whatever the key order", () => {
  const tags: TagSet[] = [{ a: "1", b: "2" }, { b: "2", a: "1" }, { a: "1" }];
  expect(encodeTagSets(tags, 3)).toEqual({
    sets: [{ a: "1", b: "2" }, { a: "1" }],
    setIndex: [0, 0, 1],
  });
});

// jsonb equality ignores key order, so a later write's `{line,sensor}` finds the stored row.
test("a later write reuses a stored set, whatever its key order", async ({ sql, database }) => {
  await writeSets(sql, database, [{ sensor: "s1", line: "a" }]);
  const batch = batchOf(TABLE, [2, 2], { value: [1, 1] }, [{ line: "a", sensor: "s1" }, TAGLESS]);
  expect(await writeData(sql, database, batch)).toBe(2);
  expect(await tagSetsOf(sql, database, TABLE)).toEqual([{ sensor: "s1", line: "a" }, TAGLESS]);
});

test("tags list each column's distinct values in byte order", async ({ sql, database }) => {
  await writeSets(sql, database, [
    TAGLESS,
    { sensor: "s10" },
    { sensor: "s2" },
    { sensor: "s2", line: "a" },
    { sensor: "S3" },
    { sensor: "s-1" },
    { line: "b" },
  ]);
  expect(await listTags(sql, database, TABLE)).toEqual({
    sensor: ["S3", "s-1", "s10", "s2"],
    line: ["a", "b"],
  });
});

test("tags of a table without sets are empty; of an unknown table or database, an error", async ({
  sql,
  database,
}) => {
  await createTable(sql, database, { name: TABLE, columns: [] });
  expect(await listTags(sql, database, TABLE)).toEqual({});
  await expect(listTags(sql, database, "x" as TableName)).rejects.toThrow(UnknownTableError);
  await expect(listTags(sql, "x" as DatabaseName, TABLE)).rejects.toThrow(UnknownDatabaseError);
});

test("a tag's values list distinct in byte order across pages", async ({ sql, database }) => {
  await writeSets(sql, database, [
    TAGLESS,
    { sensor: "s10" },
    { sensor: "s2" },
    { sensor: "s2", line: "a" },
    { sensor: "S3" },
    { sensor: "s-1" },
    { line: "b" },
  ]);
  const values = await fetchAllPages((cursor) =>
    listTagValues(sql, database, TABLE, "sensor" as ColumnName, { limit: 2, cursor }),
  );
  expect(values).toEqual(["S3", "s-1", "s10", "s2"]);
});

test("a tag without values lists none; an unknown name or a field column throws", async ({
  sql,
  database,
}) => {
  await writeSets(sql, database, [{ sensor: "s1" }]);
  const list = (db: DatabaseName, table: string, column: string) =>
    listTagValues(sql, db, table as TableName, column as ColumnName, { limit: 1 });
  expect(await list(database, TABLE, "line")).toEqual({ items: [] });
  await expect(list("x" as DatabaseName, TABLE, "sensor")).rejects.toThrow(UnknownDatabaseError);
  await expect(list(database, "x", "sensor")).rejects.toThrow(UnknownTableError);
  await expect(list(database, TABLE, "x")).rejects.toThrow(UnknownColumnError);
  await expect(list(database, TABLE, "value")).rejects.toThrow(ColumnKindError);
});

test("tag sets match a filter's containments, ANDed across keys", async ({ sql, database }) => {
  // Quotes, backslash and array syntax must survive the `::jsonb[]` round-trip.
  const odd = 'q"\\,{} ü';
  const sets: TagSet[] = [
    { sensor: "s1", line: "a" },
    { sensor: "s2", line: "a" },
    { sensor: "s3", line: "b" },
    { sensor: odd, line: "c" },
    TAGLESS,
  ];
  await writeSets(sql, database, sets);
  const match = async (filter: TagFilter) =>
    (await matchTagSets(sql, database, TABLE, filter)).map((set) => set.tags);

  expect(await match({})).toEqual(sets);
  // A key the filter does not name stays free.
  expect(await match({ sensor: "s1" })).toEqual([{ sensor: "s1", line: "a" }]);
  expect(await match({ sensor: ["s1", "s3"] })).toEqual([
    { sensor: "s1", line: "a" },
    { sensor: "s3", line: "b" },
  ]);
  expect(await match({ sensor: ["s1", "s3"], line: "b" })).toEqual([{ sensor: "s3", line: "b" }]);
  expect(await match({ sensor: "s1", line: "b" })).toEqual([]);
  expect(await match({ sensor: [odd, "s9"] })).toEqual([{ sensor: odd, line: "c" }]);
});
