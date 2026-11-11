import type { Attribute, Brand, Table } from "#types.ts";

export type TableId = Brand<number, "TableId">;
export type ColumnId = Brand<number, "ColumnId">;
export type TagSetId = Brand<number, "TagSetId">;

export type Schema = { tables: Table[]; attributes: Attribute[] };
