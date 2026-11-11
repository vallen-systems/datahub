import type { AggregateFn } from "#aggregation.ts";
import type { AttributeName, ColumnName, FieldColumn, FieldType, TagColumn } from "#types.ts";

/** A `float32` field column declared from `attribute`, named as the only writer there is names one. */
export function columnFrom(attribute: string, preAggregateFn?: AggregateFn): FieldColumn {
  const name = preAggregateFn ? `${preAggregateFn}(${attribute})` : attribute;
  return {
    kind: "field",
    name: name as ColumnName,
    type: "float32",
    attribute: attribute as AttributeName,
    preAggregateFn,
  };
}

export const field = (name: string, type: FieldType = "float64"): FieldColumn => ({
  kind: "field",
  name: name as ColumnName,
  type,
});

export const tag = (name: string): TagColumn => ({
  kind: "tag",
  name: name as ColumnName,
  type: "string",
});
