import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { expect } from "vitest";
import { field } from "#test-utils.ts";
import type { TableName } from "#types.ts";
import { recordSpans } from "../test-utils/spans.ts";
import { test, writeData, createTable, batchOf } from "./test-utils/index.ts";

const spans = recordSpans();

/** Runs `fn` under a recording parent span; its trace's query spans. */
async function queriesUnderParent(fn: () => Promise<unknown>) {
  const parent = await trace.getTracer("test").startActiveSpan("parent", async (span) => {
    try {
      await fn();
    } finally {
      span.end();
    }
    return span.spanContext();
  });
  const children = (await spans(parent.traceId)).filter((s) => s.name !== "parent");
  for (const child of children) {
    expect(child.kind).toBe(SpanKind.CLIENT);
    expect(child.parentSpanContext?.spanId).toBe(parent.spanId);
  }
  return children;
}

const byText = (text: string) => (s: { attributes: Record<string, unknown> }) =>
  s.attributes["db.query.text"] === text;

test("a write's queries are client spans under the caller's span", async ({ sql, database }) => {
  const table = "sensors" as TableName;
  await createTable(sql, database, { name: table, columns: [field("value")] });
  const children = await queriesUnderParent(() =>
    writeData(sql, database, batchOf(table, [1], { value: [1] })),
  );
  expect(children.length).toBeGreaterThan(1);
  expect(children).toContainEqual(
    expect.objectContaining({
      name: expect.stringMatching(/^INSERT /),
      status: { code: SpanStatusCode.UNSET },
      attributes: expect.objectContaining({
        "db.system.name": "postgresql",
        "db.namespace": expect.any(String),
        // Single-spaced on one line.
        "db.query.text": expect.stringMatching(/^INSERT INTO( \S+)+$/),
        "db.operation.name": "INSERT",
        "db.response.returned_rows": 1,
        "server.address": expect.any(String),
        "server.port": expect.any(Number),
      }),
    }),
  );
});

test("a failed query is an error with its SQLSTATE", async ({ sql }) => {
  const text = "SELECT * FROM missing";
  const [span] = (
    await queriesUnderParent(() =>
      expect(sql.unsafe(text)).rejects.toMatchObject({ code: "42P01" }),
    )
  ).filter(byText(text));
  expect(span?.status.code).toBe(SpanStatusCode.ERROR);
  expect(span?.attributes).toMatchObject({
    "error.type": "42P01",
    "db.response.status_code": "42P01",
  });
});

// A timeout ends as a cancel does.
test("a cancelled query (57014) is no error", async ({ sql }) => {
  const text = "SELECT pg_sleep(10)";
  const children = await queriesUnderParent(() =>
    expect(
      sql.begin(async (tx) => {
        await tx`SET LOCAL statement_timeout = 10`;
        await tx.unsafe(text);
      }),
    ).rejects.toMatchObject({ code: "57014" }),
  );
  const [span] = children.filter(byText(text));
  expect(span?.status.code).toBe(SpanStatusCode.UNSET);
  expect(span?.attributes).toMatchObject({ "db.response.status_code": "57014" });
  expect(span?.attributes["error.type"]).toBeUndefined();
});

test("no span without a recording parent", async ({ sql }) => {
  const text = "SELECT 'unparented'";
  await sql.unsafe(text);
  expect((await spans()).filter(byText(text))).toEqual([]);
});
