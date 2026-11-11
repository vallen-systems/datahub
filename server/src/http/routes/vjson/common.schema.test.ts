import { describe, expect, test } from "vitest";
import {
  AttributeIdSchema,
  AttributeSchema,
  VirtualChannelAttributeSchema,
  VirtualChannelSchema,
} from "./common.schema.ts";

describe("AttributeSchema", () => {
  test.each([
    [{ softLimits: [] }, true],
    [{ softLimits: [0] }, true],
    [{ softLimits: [null, null] }, true],
    [{ softLimits: null }, false],
    [{ softLimits: [0, 100, 200] }, false],
    [{ diagramScale: null }, false],
  ])("%j accepted: %s", (extra, accepted) => {
    expect(AttributeSchema.safeParse({ type: "float32", ...extra }).success).toBe(accepted);
  });
});

// The language has one authority and one test table, both in column.ts. What is left to prove
// here is the wiring: an entry the parser accepts, one it refuses in its own words, and a
// non-string, which never reaches it.
describe("VirtualChannelAttributeSchema", () => {
  const entry = (value: unknown) => VirtualChannelAttributeSchema.safeParse(value);

  test("a column entry is accepted", () => {
    expect(entry("min(TEMP1)").success).toBe(true);
  });

  test("a grammar error surfaces, naming the cause", () => {
    const result = entry("bogus(TEMP1)");
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]!.message).toBe('Unknown statistical function "bogus"');
  });

  test("a non-string is refused before the parser sees it", () => {
    expect(entry(42).success).toBe(false);
  });
});

// The id character class, pinned at its schema-side enforcement point. `parseColumn` reads the
// same `NAME_PATTERN`, so the two cannot disagree; column.test.ts pins its wording, not this class.
describe("AttributeIdSchema", () => {
  test.each(["A", "a_1", "a-b", "1TEMP", "123", "X".repeat(64)])("%s is an id", (id) => {
    expect(AttributeIdSchema.safeParse(id).success).toBe(true);
  });

  // `deltaT()` is a function spelling, `_` the server's prefix: neither is a client id.
  test.each(["", "X".repeat(65), "-a", "a b", "TEMPÉ", "ТЕМП", "deltaT()", "_"])(
    "%s is not",
    (id) => {
      expect(AttributeIdSchema.safeParse(id).success).toBe(false);
    },
  );
});

describe("VirtualChannelSchema", () => {
  test("valid", () => {
    const result = VirtualChannelSchema.safeParse({
      attributes: ["AbsDateTime", "TEMP1"],
    });
    expect(result.success).toBe(true);
  });

  test("AbsDateTime not first rejected", () => {
    const result = VirtualChannelSchema.safeParse({
      attributes: ["TEMP1", "AbsDateTime"],
    });
    expect(result.success).toBe(false);
  });

  // No layer refuses a channel of no columns, and GET /setup serializes one back through here.
  test("the timestamp alone is a channel", () => {
    const result = VirtualChannelSchema.safeParse({
      attributes: ["AbsDateTime"],
    });
    expect(result.success).toBe(true);
  });

  test('name "" rejected', () => {
    const result = VirtualChannelSchema.safeParse({ name: "", attributes: ["AbsDateTime"] });
    expect(result.success).toBe(false);
  });

  test("attributes [] rejected", () => {
    const result = VirtualChannelSchema.safeParse({ attributes: [] });
    expect(result.success).toBe(false);
  });

  // Only the tuple's leading element admits it, so a later mention is a column naming the
  // timestamp — which would otherwise shift every column after it onto the wrong value.
  test("AbsDateTime repeated rejected, naming the entry", () => {
    const result = VirtualChannelSchema.safeParse({
      attributes: ["AbsDateTime", "A", "AbsDateTime", "B"],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]!.path).toEqual(["attributes", 2]);
  });
});
