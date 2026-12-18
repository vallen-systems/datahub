import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { SpanKind } from "@opentelemetry/api";
import { beforeEach, expect, test, vi } from "vitest";
import { hashToken } from "#auth.ts";
import { InvalidCursorError } from "#errors.ts";
import { AUTH_HEADER, createTestToken, SILENT_LOGGER } from "#http/test-utils/index.ts";
import type { Storage } from "#storage/index.ts";
import { recordSpans } from "#test-utils/spans.ts";
import type { Cursor, DatabaseName } from "#types.ts";
import { createApp } from "./app.ts";

const CREATED_AT = Temporal.Instant.from("2026-01-01T00:00:00Z");

const resolveToken = vi.fn<Storage["resolveToken"]>();
const createDatabase = vi.fn<Storage["createDatabase"]>(async (name) => ({
  name,
  createdAt: CREATED_AT,
}));
const deleteTable = vi.fn<Storage["deleteTable"]>();
const listTokens = vi.fn<Storage["listTokens"]>(async () => ({
  items: [],
  nextCursor: "next" as Cursor,
}));
const mockStorage = {
  createDatabase,
  deleteTable,
  listTokens,
  listDatabases: vi.fn<Storage["listDatabases"]>(async () => ({
    items: [{ name: "plant-a" as DatabaseName, createdAt: CREATED_AT }],
  })),
  resolveToken,
} as unknown as Storage;

const app = createApp(mockStorage, SILENT_LOGGER);
const spans = recordSpans();

beforeEach(() => {
  vi.clearAllMocks();
  resolveToken.mockImplementation(async (hash) =>
    Buffer.from(hash).equals(hashToken("test-token")) ? createTestToken(["admin"], "*") : null,
  );
});

async function connect() {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      requestInit: { headers: AUTH_HEADER },
      fetch: async (url, init) => app.request(url, init),
    }),
  );
  return client;
}

async function callTool(name: string, args: Record<string, unknown> = {}) {
  return (await connect()).callTool({ name, arguments: args });
}

function text(result: unknown) {
  const content = (result as CallToolResult).content[0];
  return content?.type === "text" ? content.text : "";
}

test("lists the x-mcp operations with their annotations", async () => {
  const { tools } = await (await connect()).listTools();
  expect(tools.map((t) => t.name)).toEqual([
    "listTokens",
    "getCurrentToken",
    "deleteToken",
    "createDatabase",
    "listDatabases",
    "deleteDatabase",
    "listTables",
    "deleteTable",
  ]);
  expect(tools.find((t) => t.name === "createDatabase")?.annotations).toEqual({
    destructiveHint: false,
    openWorldHint: false,
  });
});

test("calls a tool without arguments", async () => {
  const result = await callTool("listDatabases");
  expect(result.isError).toBe(false);
  expect(result.structuredContent).toEqual({
    items: [{ name: "plant-a", createdAt: "2026-01-01T00:00:00Z" }],
  });
});

test("calls a tool with path parameters", async () => {
  const result = await callTool("deleteTable", { database: "plant-a", table: "t 1" });
  expect(result.isError).toBe(false);
  expect(result.content).toEqual([]);
  expect(deleteTable).toHaveBeenCalledWith("plant-a", "t 1");
});

test("calls a tool with a body, validated against the input schema", async () => {
  const invalid = await callTool("createDatabase", { body: { name: "not valid!" } });
  expect(invalid.isError).toBe(true);
  expect(text(invalid)).toMatch(/Input validation/);
  expect(createDatabase).not.toHaveBeenCalled();

  const result = await callTool("createDatabase", { body: { name: "plant-c" } });
  expect(result.isError).toBe(false);
  expect(createDatabase).toHaveBeenCalledWith("plant-c");
});

test("calls a tool with query parameters", async () => {
  const { tools } = await (await connect()).listTools();
  const schema = tools.find((t) => t.name === "listTokens")!.inputSchema;
  expect(schema.properties?.limit).toMatchObject({ type: "integer", maximum: 1000 });

  const result = await callTool("listTokens", { limit: 5, cursor: "abc" });
  expect(listTokens).toHaveBeenCalledWith({ limit: 5, cursor: "abc" });
  expect(result.structuredContent).toEqual({ items: [], nextCursor: "next" });

  await callTool("listTokens");
  expect(listTokens).toHaveBeenLastCalledWith({ limit: 100 });
});

test("surfaces a bad cursor as a tool error", async () => {
  listTokens.mockRejectedValueOnce(new InvalidCursorError("abc"));
  const result = await callTool("listTokens", { cursor: "abc" });
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ status: 400, detail: "Invalid cursor: abc" });
});

// A replay is no second request: one INTERNAL span under the /mcp call's SERVER span.
test("a tool call is one trace", async () => {
  await callTool("listDatabases");
  const recorded = await spans();
  const replay = recorded.find((s) => s.kind === SpanKind.INTERNAL);
  expect(replay?.name).toBe("GET /v1/databases");
  const parent = recorded.find((s) => s.spanContext().spanId === replay!.parentSpanContext?.spanId);
  expect(parent).toMatchObject({ name: "POST /mcp", kind: SpanKind.SERVER });
});

test("lists only the tools the token permits", async () => {
  resolveToken.mockResolvedValue(createTestToken(["database:read"], "*"));
  const { tools } = await (await connect()).listTools();
  expect(tools.map((t) => t.name)).toEqual(["getCurrentToken", "listDatabases", "listTables"]);
});

test("surfaces the forwarded token's 403 as a tool error", async () => {
  resolveToken.mockResolvedValue(createTestToken(["database:read"], ["plant-b"]));
  const result = await callTool("listTables", { database: "plant-a" });
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ status: 403 });
});
