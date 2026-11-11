import { describe, expect } from "vitest";
import { test } from "./test-utils/index.ts";

describe("columnstore policy", () => {
  // The declarative CREATE TABLE mints this policy itself, so a schema change can alter it unnoticed.
  test("compresses `data` a day after a chunk closes, and nothing else", async ({ sql }) => {
    const jobs = await sql`
      SELECT (config->>'compress_after')::interval AS compress_after, schedule_interval
      FROM timescaledb_information.jobs
      WHERE hypertable_name = 'data'
    `;
    expect(jobs).toEqual([{ compress_after: "1 day", schedule_interval: "1 day" }]);
  });
});
