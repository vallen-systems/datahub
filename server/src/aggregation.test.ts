import { describe, expect, test } from "vitest";
import { aggregateUnit, parseAggregateFn, resolveAggregateFn } from "./aggregation.ts";
import { IncompatibleAggregateFnError, UnknownAggregateFnError } from "./errors.ts";

describe("parseAggregateFn", () => {
  test("accepts a name in the vocabulary, rejects one outside it", () => {
    expect(parseAggregateFn("avg")).toBe("avg");
    expect(() => parseAggregateFn("median")).toThrow(new UnknownAggregateFnError("median"));
  });
});

describe("resolveAggregateFn", () => {
  test("any other function over a pre-aggregated series is refused", () => {
    expect(() => resolveAggregateFn("avg", "min")).toThrow(
      new IncompatibleAggregateFnError("avg", "min"),
    );
  });

  test("stored count still refuses sum, the function it derives", () => {
    expect(() => resolveAggregateFn("sum", "count")).toThrow(IncompatibleAggregateFnError);
  });
});

describe("aggregateUnit", () => {
  test.each([
    [undefined, "°C", "°C"],
    ["count", "°C", undefined],
    ["avg", "°C", "°C"],
    ["first", "°C", "°C"],
    ["var", "°C", "°C^2"],
    ["var", "m/s", "(m/s)^2"],
    ["var", "m^2", "(m^2)^2"],
    ["var", undefined, undefined],
  ] as const)("%s of %s is %s", (fn, unit, expected) => {
    expect(aggregateUnit(fn, unit)).toBe(expected);
  });
});
