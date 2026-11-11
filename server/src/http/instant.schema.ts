import { z } from "@hono/zod-openapi";

// Postgres spells neither year 0 nor five digits, so instants outside its range fail there.
// Compared as bigints: `Temporal.Instant.compare` costs several times more.
const MIN_EPOCH_NS = Temporal.Instant.from("0001-01-01T00:00:00Z").epochNanoseconds;
const MAX_EPOCH_NS = Temporal.Instant.from("9999-12-31T23:59:59.999999Z").epochNanoseconds;

/**
 * Floored to microseconds, like the Influx route, before Postgres can round it to nearest.
 * Digits past nanoseconds, which the format admits and `Instant` refuses, go first.
 */
function parseInstant(iso: string, payload: z.core.ParsePayload<string>) {
  let instant = Temporal.Instant.from(iso.replace(/(\.\d{9})\d+/, "$1"));
  // `trunc` on an `Instant` floors, pre-1970 too. Skipped when exact: rounding is costly.
  if (instant.epochNanoseconds % 1000n !== 0n) {
    instant = instant.round({ smallestUnit: "microsecond", roundingMode: "trunc" });
  }
  const ns = instant.epochNanoseconds;
  if (ns < MIN_EPOCH_NS || ns > MAX_EPOCH_NS) {
    payload.issues.push({
      code: "custom",
      message: "must be between years 1 and 9999 UTC",
      input: iso,
    });
    return z.NEVER;
  }
  return instant;
}

function serializeInstant(instant: Temporal.Instant) {
  return instant.toString();
}

/**
 * The wire timestamp, both ways: `z.decode` takes a request's ISO 8601 string to the domain's
 * `Instant`, `z.encode` takes an `Instant` back to the ISO 8601 a response carries. The asymmetry
 * is policy — accept any offset, always emit `Z`.
 *
 * One schema serves both directions, no flipped twin for responses: the library never runs a
 * response schema, the generator renders a pipe's input side, which is the wire string either way,
 * and `c.json()` is typed through hono's `JSONParsed`, which resolves an `Instant` to the `string`
 * its `toJSON` returns — the very thing `z.encode` produces.
 */
export const InstantSchema = z
  .codec(
    z.iso.datetime({ offset: true, error: "Must be an ISO 8601 timestamp with a zone" }),
    z.instanceof(Temporal.Instant),
    { decode: parseInstant, encode: serializeInstant },
  )
  .describe(
    "ISO 8601 timestamp with a zone, years 1 to 9999 UTC. The server rounds it down to microseconds.",
  )
  .openapi({ examples: ["2020-01-21T12:50:23.123456Z"] });
