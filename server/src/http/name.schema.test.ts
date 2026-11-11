import { describe, expect, test } from "vitest";
import { DatabaseNameSchema } from "./name.schema.ts";

// Both brands wrap the same `NameSchema`, so one of them pins the reservation for both.
describe("DatabaseNameSchema", () => {
  test.each(["a_b", "a-b", "X".repeat(64)])("%s is a name", (name) => {
    expect(DatabaseNameSchema.safeParse(name).success).toBe(true);
  });

  test.each(["_foo", "-foo", "X".repeat(65)])("%s is not", (name) => {
    expect(DatabaseNameSchema.safeParse(name).success).toBe(false);
  });
});
