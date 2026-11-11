import { OpenAPIHono, z } from "@hono/zod-openapi";
import { describe, expect, test } from "vitest";
import { InstantSchema } from "./instant.schema.ts";

// Epoch milliseconds are among the rejected inputs, so the helper takes what a body may carry.
const decode = (value: unknown) => z.safeDecode(InstantSchema, value as string);

describe("InstantSchema", () => {
  test.each([
    ["2020-01-21T12:50:23Z", "2020-01-21T12:50:23Z"],
    ["2020-01-21T12:50:23.123456Z", "2020-01-21T12:50:23.123456Z"],
    // The vJSON reference drops the offset and would store 14:50:23; we apply it, deliberately.
    ["2020-01-21T14:50:23+02:00", "2020-01-21T12:50:23Z"],
    // Postgres' range, inclusive.
    ["0001-01-01T00:00:00Z", "0001-01-01T00:00:00Z"],
    ["9999-12-31T23:59:59.999999Z", "9999-12-31T23:59:59.999999Z"],
    // Sub-µs digits, even past what an `Instant` holds, are truncated rather than refused.
    ["2020-01-21T12:50:23.1234567891Z", "2020-01-21T12:50:23.123456Z"],
    // Floored, not cut toward the epoch.
    ["1969-12-31T23:59:59.9999995Z", "1969-12-31T23:59:59.999999Z"],
  ])("timestamp %j decoded to %s", (input, expected) => {
    expect(z.decode(InstantSchema, input).toString()).toBe(expected);
  });

  test.each([
    // Zone-less, date-only and space-separated: accepted by the vJSON reference, refused here.
    "2020-01-21T12:50:23",
    "2020-04-01",
    "2020-04-04 00:00:00",
    // Legal RFC 3339 that the spec's Zulu grammar does not spell.
    "2020-04-05t00:00:00z",
    "2020-01-21T14:50:23+0200",
    "2020-01-21T14:50:23+02",
    "2020-01-21T14:50:23+02:00:30",
    "20200121T125023Z",
    // Seconds are mandatory: the spec spells `hh:mm:ss`, as does RFC 3339 for a zoned time.
    "2020-01-21T12:50Z",
    "2020-01-21T12:50:23Z[Europe/Berlin]",
    // Values that look well-formed but are not instants.
    "2016-12-31T23:59:60Z",
    "2020-02-30T00:00:00Z",
    "2020-01-21T24:00:00Z",
    "2020-01-21T12:50:23+25:00",
    // Epoch milliseconds: accepted by neither the spec nor us.
    1577880000000,
  ])("timestamp %j rejected", (timestamp) => {
    expect(decode(timestamp).success).toBe(false);
  });

  test.each([
    ["2020-04-01", "ISO 8601 timestamp with a zone"],
    // Judged in UTC, so an offset can carry a spelled year past either end, here by 1 µs.
    ["0000-12-31T23:59:59Z", "years 1 and 9999"],
    ["0001-01-01T00:00:59.999999+00:01", "years 1 and 9999"],
    ["9999-12-31T23:59:00-00:01", "years 1 and 9999"],
  ])("timestamp %j rejected with a message naming %j", (timestamp, message) => {
    const [issue] = decode(timestamp).error!.issues;
    expect(issue!.message).toContain(message);
  });

  // An `Instant` holds no offset, so the encoder's only say is the form it emits: seconds always,
  // fractions when there are any, `Z` throughout.
  test.each(["2020-01-21T12:50:23Z", "2020-01-21T12:50:00Z", "2020-01-21T12:50:23.123456Z"])(
    "instant %j encoded unchanged",
    (canonical) => {
      expect(z.encode(InstantSchema, Temporal.Instant.from(canonical))).toBe(canonical);
    },
  );

  // What both directions rest on: the generator renders a pipe's input side, the wire string.
  test("renders as a date-time string", () => {
    const app = new OpenAPIHono();
    app.openAPIRegistry.register("Instant", InstantSchema);
    const document = app.getOpenAPI31Document({
      openapi: "3.1.0",
      info: { title: "test", version: "0" },
    });
    expect(document.components?.schemas?.Instant).toMatchObject({
      type: "string",
      format: "date-time",
    });
  });
});
