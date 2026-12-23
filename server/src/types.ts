import type { z } from "zod";
import type { AggregateFn } from "./aggregation.ts";

/** A nominal type: zod's brand, so a request schema's `.brand()` yields the domain type. */
export type Brand<T, B extends string> = T & z.$brand<B>;

export type DatabaseName = Brand<string, "DatabaseName">;
/** Some databases, or `"*"`: every one, present and future. */
export type DatabaseSelection = DatabaseName[] | "*";
export type TableName = Brand<string, "TableName">;
export type ColumnName = Brand<string, "ColumnName">;
export type AttributeName = Brand<string, "AttributeName">;

/** Microseconds since the epoch: the storage resolution. */
export type EpochMicroseconds = Brand<number, "EpochMicroseconds">;

/** A width in microseconds, not a point on the clock. */
export type Microseconds = Brand<number, "Microseconds">;

export type Milliseconds = Brand<number, "Milliseconds">;

/** Opaque to clients: see `cursor.ts`. */
export type Cursor = Brand<string, "Cursor">;

export type ListOptions = { limit: number; cursor?: Cursor };

/** One page of a list; `nextCursor` is absent on the last. */
export type Page<T> = { items: T[]; nextCursor?: Cursor };

export type Database = {
  name: DatabaseName;
  createdAt: Temporal.Instant;
};

/** A precision contract, not storage: every value is float8, so `bool` is 0/1 and int64 is lossy past 2^53. */
export const FIELD_TYPES = [
  "int16",
  "uint16",
  "int32",
  "uint32",
  "int64",
  "uint64",
  "float32",
  "float64",
  "bool",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export type FieldColumn = {
  kind: "field";
  name: ColumnName;
  type: FieldType;
  /** The quantity's, never the reduced values': `var(T)` stores `°C`, like `T`. Free text. */
  unit?: string;
  description?: string;
  /** The aggregation the client applied before uploading. Absent means raw. */
  preAggregateFn?: AggregateFn;
  /** Declared from. Absent: ad hoc, which vJSON reads as `<table>.<name>`, or server-owned. */
  attribute?: AttributeName;
};

export type TagColumn = {
  kind: "tag";
  name: ColumnName;
  /** `string` is a tag's alone: stored as text, where a field's value is float8. */
  type: "string";
  /** A tag value is identity, not a quantity. */
  unit?: never;
  description?: string;
  /** A tag is never pre-aggregated; stated so reading it off a `Column` needs no narrowing. */
  preAggregateFn?: never;
  attribute?: AttributeName;
};

export type Column = FieldColumn | TagColumn;

export type Table = {
  name: TableName;
  title?: string;
  description?: string;
  properties?: string[];
  columns: Column[];
};

export type TableSummary = Pick<Table, "name" | "title" | "description">;

/** Display hints. A type alias so postgres.js accepts it as jsonb via its implicit index signature. */
export type Display = {
  scale?: "lin" | "log";
  limits?: [lower: number | null, upper: number | null];
  format?: string;
};

/** A quantity columns are declared from, and a vJSON dictionary entry. */
export type Attribute = {
  name: AttributeName;
  /** Never `string`: nothing creates a tag attribute until `write_lp`. */
  type: FieldType;
  unit?: string;
  description?: string;
  display?: Display;
};

export type TagSet = Record<string, string>;

export const TAGLESS: TagSet = Object.freeze({});
