import { expect, test } from "vitest";
import type { EpochMicroseconds } from "./types.ts";
import { fromEpochMicroseconds, TimeFormatter, toEpochMicroseconds } from "./utils.ts";

test("TimeFormatter matches Temporal, also across days and before 1970", () => {
  const times = [
    "0001-01-01T00:00:00Z",
    "1970-01-01T00:00:00Z",
    "2026-03-01T12:34:56.000007Z",
    "1970-01-01T00:00:00.000001Z",
    "9999-12-31T23:59:59.999968Z",
    // A float8 rounds it to +010000-01-01.
    "9999-12-31T23:59:59.999999Z",
  ].map((s) => toEpochMicroseconds(Temporal.Instant.from(s)));
  const formatter = new TimeFormatter();
  for (const us of [...times, ...times.map((t) => (t - 1) as EpochMicroseconds)]) {
    expect(formatter.format(us)).toBe(
      fromEpochMicroseconds(us).toString({ fractionalSecondDigits: 6 }),
    );
  }
});
