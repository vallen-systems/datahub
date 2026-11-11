import { describe, expect, test } from "vitest";
import { SetupSchema } from "./setup.schema.ts";

describe("SetupSchema", () => {
  const setup = (attributes: string[]) =>
    SetupSchema.safeParse({
      attributes: { AbsDateTime: { type: "dateTime" }, TEMP1: { type: "float32" } },
      virtual_channels: { stat: { attributes } },
    });

  // Existence is a state judgment, made by Postgres
  test("a column naming an undeclared attribute is not a shape error", () => {
    expect(setup(["AbsDateTime", "NOPE"]).success).toBe(true);
  });
});
