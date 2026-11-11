/**
 * The vJSON column grammar `ID | fn(ID) | deltaT()`, and its inverse. Stated once here so the
 * schemas that validate with it and the converters that translate with it cannot disagree.
 */
import { AGGREGATE_FNS, type AggregateFn } from "#aggregation.ts";
import { isReservedColumnName, NAME_PATTERN } from "#http/name.schema.ts";
import type { AttributeName, Column, ColumnName } from "#types.ts";
import { ABS_DATE_TIME_ID, DELTA_T_COLUMN, DELTA_T_FN, STAT_FNS } from "./constants.ts";

/**
 * A row carries its timestamp positionally, and the domain cannot store a `dateTime` attribute,
 * so no column may name it — `max(AbsDateTime)` included.
 */
const TIMESTAMP_NOT_A_COLUMN = `"${ABS_DATE_TIME_ID}" is the row's timestamp, not a column`;

/** The spec makes function names case-insensitive; ids and types it deliberately leaves exact. */
function lookupFunction(name: string): AggregateFn | undefined {
  return AGGREGATE_FNS.find((fn) => STAT_FNS[fn].toLowerCase() === name.toLowerCase());
}

/**
 * How this edge names the column it declares: `fn(attribute)` in domain fn spelling, which is not
 * the wire spelling `serializeColumn` writes. Stored verbatim and never parsed back.
 */
function columnName(attribute: AttributeName, preAggregateFn?: AggregateFn): ColumnName {
  return (preAggregateFn ? `${preAggregateFn}(${attribute})` : attribute) as ColumnName;
}

export class ColumnSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ColumnSyntaxError";
  }
}

/**
 * What a spelling says: a `Column` before resolution. `attribute` is absent exactly for
 * `deltaT()`.
 */
export type ParsedColumn = Pick<Column, "name" | "attribute" | "preAggregateFn">;

/** Total over any string, so callers need not pre-validate. */
export function parseColumn(attribute: string): ParsedColumn {
  const open = attribute.indexOf("(");
  if (open === -1) {
    if (!NAME_PATTERN.test(attribute)) {
      throw new ColumnSyntaxError(`Invalid attribute id "${attribute}"`);
    }
    if (attribute === ABS_DATE_TIME_ID) throw new ColumnSyntaxError(TIMESTAMP_NOT_A_COLUMN);
    if (isReservedColumnName(attribute)) {
      throw new ColumnSyntaxError(`"${attribute}" is reserved for the time column`);
    }
    const attributeName = attribute as AttributeName;
    return { name: columnName(attributeName), attribute: attributeName };
  }
  if (!attribute.endsWith(")")) {
    throw new ColumnSyntaxError(`Malformed column "${attribute}"`);
  }
  const fn = attribute.slice(0, open);
  const attributeId = attribute.slice(open + 1, -1);
  // `deltaT()` names no attribute: the server's own column.
  if (fn.toLowerCase() === DELTA_T_FN.toLowerCase()) {
    if (attributeId !== "") throw new ColumnSyntaxError(`"${DELTA_T_FN}" takes no attribute`);
    return { name: DELTA_T_COLUMN.name };
  }
  const preAggregateFn = lookupFunction(fn);
  if (preAggregateFn === undefined) {
    throw new ColumnSyntaxError(`Unknown statistical function "${fn}"`);
  }
  if (attributeId === "") {
    throw new ColumnSyntaxError(`Statistical function "${fn}" needs an attribute`);
  }
  if (!NAME_PATTERN.test(attributeId)) {
    throw new ColumnSyntaxError(`Invalid attribute id "${attributeId}"`);
  }
  // The reserved id last, so `bogus(AbsDateTime)` still blames the function name the client
  // got wrong.
  if (attributeId === ABS_DATE_TIME_ID) throw new ColumnSyntaxError(TIMESTAMP_NOT_A_COLUMN);
  const attributeName = attributeId as AttributeName;
  return {
    name: columnName(attributeName, preAggregateFn),
    attribute: attributeName,
    preAggregateFn,
  };
}

/** `id` is how this wire spells the column's attribute: an ad hoc column's is `<table>.<name>`. */
export function serializeColumn(preAggregateFn: AggregateFn | undefined, id: string): string {
  if (preAggregateFn !== undefined) return `${STAT_FNS[preAggregateFn]}(${id})`;
  return id;
}
