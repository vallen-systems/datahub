import { describe, expect, test } from "vitest";
import { AGGREGATE_FNS } from "#aggregation.ts";
import type { AttributeName, ColumnName } from "#types.ts";
import { parseColumn, serializeColumn } from "./column.ts";

const TEMP1 = "TEMP1" as AttributeName;
const T = "T" as AttributeName;
const DELTA_T = "deltaT" as AttributeName;

const name = (s: string) => s as ColumnName;

describe("parseColumn / serializeColumn", () => {
  test("a plain id is a raw column named after it", () => {
    expect(parseColumn("TEMP1")).toEqual({ name: TEMP1, attribute: TEMP1 });
    expect(serializeColumn(undefined, TEMP1)).toBe("TEMP1");
  });

  // `nbVals` and `stdDev`: the two wire names that differ from the domain's, casing included.
  // The stored name takes the domain's spelling, the wire keeps its own.
  test("canonical spelling, whatever the client sent", () => {
    expect(parseColumn("NBVALS(T)")).toEqual({
      name: name("count(T)"),
      attribute: T,
      preAggregateFn: "count",
    });
    expect(parseColumn("stddev(T)")).toEqual({
      name: name("stddev(T)"),
      attribute: T,
      preAggregateFn: "stddev",
    });
    expect(serializeColumn("count", T)).toBe("nbVals(T)");
    expect(serializeColumn("stddev", T)).toBe("stdDev(T)");
  });

  test.each(AGGREGATE_FNS)("%s round-trips", (preAggregateFn) => {
    expect(parseColumn(serializeColumn(preAggregateFn, TEMP1))).toEqual({
      name: name(`${preAggregateFn}(TEMP1)`),
      attribute: TEMP1,
      preAggregateFn,
    });
  });

  // Two names, not one: `deltaT()` is an unlinked column under the reserved prefix, so a
  // plain `deltaT` is an ordinary attribute and reduces like any other.
  test("deltaT() and plain deltaT are separate columns", () => {
    expect(parseColumn("DELTAT()")).toEqual({ name: name("_deltaT") });
    expect(parseColumn("deltaT")).toEqual({ name: DELTA_T, attribute: DELTA_T });
    expect(parseColumn("min(deltaT)")).toEqual({
      name: name("min(deltaT)"),
      attribute: DELTA_T,
      preAggregateFn: "min",
    });
  });

  // An unknown name is refused before its arity: the name is what the client got wrong.
  test.each([
    ["deltaT(TEMP1)", '"deltaT" takes no attribute'],
    ["bogus(TEMP1)", 'Unknown statistical function "bogus"'],
    ["bogus()", 'Unknown statistical function "bogus"'],
    // Folded to look up, echoed as sent.
    ["MIN()", 'Statistical function "MIN" needs an attribute'],
    ["min()", 'Statistical function "min" needs an attribute'],
    ["min(TEMP1", 'Malformed column "min(TEMP1"'],
    ["a.b", 'Invalid attribute id "a.b"'],
    ["min(a.b)", 'Invalid attribute id "a.b"'],
    ["AbsDateTime", '"AbsDateTime" is the row\'s timestamp, not a column'],
    ["max(AbsDateTime)", '"AbsDateTime" is the row\'s timestamp, not a column'],
    ["min(AbsDateTime)", '"AbsDateTime" is the row\'s timestamp, not a column'],
    ["min(deltaT())", 'Invalid attribute id "deltaT()"'],
    ["Time", '"Time" is reserved for the time column'],
    // The reserved id is judged last, so this still blames the name the client got wrong.
    ["bogus(AbsDateTime)", 'Unknown statistical function "bogus"'],
  ])("%s is refused: %s", (attribute, message) => {
    expect(() => parseColumn(attribute)).toThrow(message);
  });
});
