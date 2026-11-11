import { expect } from "vitest";
import { ABS_DATE_TIME_ID, VJSON_ABS_DATE_TIME } from "#http/routes/vjson/constants.ts";
import { test } from "./test-utils.ts";

const VJSON = "/upload/vjson/v1";

test("uploaded rows come back as Grafana JSON frames", async ({ upload, admin, database }) => {
  const setup = {
    attributes: {
      [ABS_DATE_TIME_ID]: VJSON_ABS_DATE_TIME,
      A: { type: "float32", unit: "dB" },
    },
    virtual_channels: { hits: { attributes: [ABS_DATE_TIME_ID, "A", "var(A)"] } },
  };
  expect((await upload.post(`${VJSON}/setup`, setup)).status).toBe(201);

  const uploaded = await upload.post(`${VJSON}/data`, {
    data: [
      ["hits", "2020-01-01T12:00:00Z", 10, 1],
      ["hits", "2020-01-01T12:00:01Z", 20, 2],
      ["hits", "2020-01-01T12:00:02Z", 30, 3],
    ],
  });
  expect(uploaded.status).toBe(201);

  // 12:00:00Z is on the bucket grid, so the three rows fall in one 60 s bucket.
  const res = await admin.post("/v1/grafana/query", {
    spec: {
      version: 1,
      database,
      table: "hits",
      dimensions: [{ kind: "time" }],
      aggregations: [
        { column: "A", fn: "avg" },
        { column: "var(A)", fn: "var" },
      ],
    },
    range: { from: "2020-01-01T12:00:00Z", to: "2020-01-01T12:00:03Z" },
    intervalMs: 60_000,
  });

  expect(res.status).toBe(200);
  const [avg, variance] = await res.json();
  expect(avg).toEqual({
    schema: {
      meta: {
        type: "timeseries-multi",
        typeVersion: [0, 1],
        custom: {
          grids: [
            {
              start: 1_577_880_000_000_000,
              end: 1_577_880_060_000_000,
              width: 60_000_000,
              count: 1,
            },
          ],
        },
        // Three points each of A and var(A).
        stats: [
          { displayName: "Postgres query time", value: expect.any(Number), unit: "ms" },
          { displayName: "Data points", value: 6 },
        ],
      },
      fields: [
        {
          name: "time",
          type: "time",
          typeInfo: { frame: "time.Time", nullable: false },
        },
        {
          name: "avg(A)",
          type: "number",
          typeInfo: { frame: "float64", nullable: true },
          config: { unit: "dB", displayNameFromDS: "avg(A)" },
        },
      ],
    },
    data: { values: [[1_577_880_000_000], [20]] },
  });
  expect(variance.schema.fields[1].config).toEqual({
    unit: "suffix:dB^2",
    displayNameFromDS: "var(var(A))",
  });
  expect(variance.schema.meta.stats).toBeUndefined();
});
