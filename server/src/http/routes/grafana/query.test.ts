import { describe, expect, test, vi, beforeEach } from "vitest";
import {
  ColumnKindError,
  IncompatibleAggregateFnError,
  QueryTimeoutError,
  QueryTooLargeError,
  UnknownColumnError,
  UnknownDatabaseError,
  UnknownTableError,
} from "#errors.ts";
import { createBaseApp } from "#http/factory.ts";
import { AUTH_HEADER, createTestToken, SILENT_LOGGER } from "#http/test-utils/index.ts";
import { columnFrom } from "#test-utils.ts";
import type { EpochMicroseconds, DatabaseName, Milliseconds } from "#types.ts";
import type { JsonFrame } from "./frames.ts";
import { QuerySpecSchema } from "./query.schema.ts";
import { createQueryRoute, toQuery, type QueryPort } from "./query.ts";

const TOKEN = createTestToken(["database:read"], "*");
const DATABASE = "plant-a" as DatabaseName;

const RANGE_ISO = { from: "2024-01-01T00:00:00Z", to: "2024-01-02T00:00:00Z" };
const RANGE = {
  from: Temporal.Instant.from(RANGE_ISO.from),
  to: Temporal.Instant.from(RANGE_ISO.to),
};

const SPEC = {
  version: 1,
  database: DATABASE,
  table: "engine",
  aggregations: [{ column: "temp", fn: "avg" }],
};

const spec = (patch: object = {}) => QuerySpecSchema.parse({ ...SPEC, ...patch });

describe("toQuery", () => {
  test("the time width is interval · 1000 exactly; other dimensions pass through", () => {
    const field = { kind: "field", column: "rpm", buckets: { width: 0.1 } };
    const tag = { kind: "tag", column: "sensor" };
    const query = toQuery(
      spec({ dimensions: [{ kind: "time" }, field, tag] }),
      DATABASE,
      RANGE,
      300 as Milliseconds,
    );
    expect(query.dimensions).toEqual([{ kind: "time", buckets: { width: 300_000 } }, field, tag]);
  });
});

const mockStorage: QueryPort = {
  resolveToken: vi.fn<QueryPort["resolveToken"]>(),
  query: vi.fn<QueryPort["query"]>(),
};

const app = createBaseApp(SILENT_LOGGER).route("/", createQueryRoute(mockStorage));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(mockStorage.resolveToken).mockResolvedValue(TOKEN);
});

const postQuery = (body: unknown) =>
  app.request("/query", {
    method: "POST",
    headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

describe("POST /query", () => {
  const grid = {
    start: 1_704_067_200_000_000,
    end: 1_704_067_260_000_000,
    width: 60_000_000,
    count: 1,
  };

  test("folds the envelope, runs the query and returns the frames as JSON", async () => {
    vi.mocked(mockStorage.query).mockResolvedValue({
      dimensions: [{ kind: "time", grid, values: [grid.start as EpochMicroseconds] }],
      aggregations: [{ column: columnFrom("temp"), fn: "avg", values: [25.5] }],
      stats: { points: 1 },
    });

    const res = await postQuery({
      spec: { ...SPEC, dimensions: [{ kind: "time" }] },
      range: RANGE_ISO,
      intervalMs: 60_000,
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^application\/json/);
    expect(mockStorage.query).toHaveBeenCalledWith(
      {
        database: DATABASE,
        table: "engine",
        range: { from: RANGE.from, to: RANGE.to.add({ milliseconds: 1 }) },
        filters: { tags: {} },
        dimensions: [{ kind: "time", buckets: { width: 60_000_000 } }],
        aggregations: [{ column: "temp", fn: "avg" }],
      },
      { timeout: 25_000, signal: expect.any(AbortSignal) },
    );
    // The frame the result builds, field by field, is frames.test.ts'.
    const frame = ((await res.json()) as JsonFrame[])[0]!;
    expect(frame.schema.fields.map((f) => f.name)).toEqual(["time", "avg(temp)"]);
    expect(frame.data.values).toEqual([[1_704_067_200_000], [25.5]]);
  });

  // Which format a shape and pin resolve to is format.test.ts'; the frame it builds, frames.test.ts'.
  test("shapes the frame by view.format", async () => {
    vi.mocked(mockStorage.query).mockResolvedValue({
      dimensions: [
        { kind: "time", grid, values: [grid.start as EpochMicroseconds] },
        { kind: "field", column: columnFrom("rpm"), grid, values: [grid.start] },
      ],
      aggregations: [{ column: columnFrom("temp"), fn: "avg", values: [25.5] }],
      stats: { points: 1 },
    });

    const res = await postQuery({
      spec: { ...SPEC, dimensions: [{ kind: "time" }, { kind: "field", column: "rpm" }] },
      view: { format: "heatmap" },
      range: RANGE_ISO,
      intervalMs: 60_000,
    });

    expect(res.status).toBe(200);
    expect(((await res.json()) as JsonFrame[])[0]!.schema.meta?.type).toBe("heatmap-cells");
  });

  test.each([
    new UnknownDatabaseError(DATABASE),
    new UnknownTableError("engine"),
    new UnknownColumnError("engine", "temp"),
    new ColumnKindError("engine", "temp", "tag"),
    new IncompatibleAggregateFnError("avg", "min"),
    new QueryTooLargeError("2000 fields over the 1000 ceiling"),
  ])("returns 422 for $name", async (err) => {
    vi.mocked(mockStorage.query).mockRejectedValue(err);
    const res = await postQuery({ spec: SPEC, range: RANGE_ISO, intervalMs: 1000 });
    expect(res.status).toBe(422);
  });

  test("returns 400 for invalid body", async () => {
    const res = await postQuery({ bad: "data" });
    expect(res.status).toBe(400);
  });

  test("returns 504 when the query exceeds the deadline", async () => {
    vi.mocked(mockStorage.query).mockRejectedValue(new QueryTimeoutError(25_000 as Milliseconds));
    const res = await postQuery({ spec: SPEC, range: RANGE_ISO, intervalMs: 1000 });
    expect(res.status).toBe(504);
  });
});
