import { describe, expect, test } from "vitest";
import { UploadDataRequestSchema } from "./data.schema.ts";

const TS = "2020-01-01T12:00:00Z";

describe("UploadDataRequestSchema", () => {
  test("conflict is case insensitive", () => {
    const result = UploadDataRequestSchema.parse({ conflict: "IGNORE", data: [["vc", TS, 1.0]] });
    expect(result.conflict).toBe("ignore");
  });

  // Arity against the channel's attributes is the domain's business: a mismatch is a per-channel
  // error under 201, so the schema takes any number of values.
  test.each([
    ["no values", ["vc", TS]],
    ["numbers and nulls", ["vc", TS, 1.0, null, 0]],
    ["200 values", ["vc", TS, ...Array.from({ length: 200 }, (_, i) => i)]],
  ])("row accepted unchanged: %s", (_label, row) => {
    const [vcId, time, ...values] = UploadDataRequestSchema.parse({ data: [row] }).data[0]!;
    expect([vcId, time.toString(), ...values]).toEqual(row);
  });

  test.each([
    ["too few elements", ["vc"]],
    ["null vcId", [null, TS, 1.0]],
    // Only a safe integer is converted; neither of these could name a channel.
    ["fractional vcId", [1.5, TS, 1.0]],
    ["unsafe integer vcId", [1e21, TS, 1.0]],
    ["null timestamp", ["vc", null, 1.0]],
    ["boolean value", ["vc", TS, true]],
    ["object value", ["vc", TS, {}]],
    ["string value", ["vc", TS, "text"]],
    ["numeric string value", ["vc", TS, "1.0"]],
  ])("row rejected: %s", (_label, row) => {
    expect(UploadDataRequestSchema.safeParse({ data: [row] }).success).toBe(false);
  });

  // What the Vallen Dashboard Uploader sends. Undocumented, see the schema.
  test.each([
    ["zero", 0, "0"],
    ["negative", -1, "-1"],
    ["largest safe integer", Number.MAX_SAFE_INTEGER, "9007199254740991"],
  ])("integer vcId converted to string: %s", (_label, vcId, expected) => {
    const [parsed] = UploadDataRequestSchema.parse({ data: [[vcId, TS, 1.0]] }).data[0]!;
    expect(parsed).toBe(expected);
  });

  test("value error names the offending tuple position", () => {
    const [issue] = UploadDataRequestSchema.safeParse({
      data: [["vc", TS, 1.0, "text"]],
    }).error!.issues;
    expect(issue!.path.join(".")).toBe("data.0.3");
  });

  // The codec is covered in `http/instant.schema.test.ts`; what the tuple owes it is the position,
  // even for an issue the codec pushes past the grammar.
  test("timestamp error names the offending tuple position", () => {
    const [issue] = UploadDataRequestSchema.safeParse({
      data: [["vc", "0000-12-31T23:59:59Z", 1.0]],
    }).error!.issues;
    expect(issue!.path.join(".")).toBe("data.0.1");
  });
});
