import { z } from "@hono/zod-openapi";
import type { Context, HonoRequest } from "hono";
import { HTTPException } from "hono/http-exception";
import assert from "node:assert/strict";
import { UnknownDatabaseError } from "#errors.ts";
import { createOperation, createRouter, RETRY_AFTER_HEADER } from "#http/factory.ts";
import { requireDatabase, type AuthPort } from "#http/middleware/auth.ts";
import { addLogFields } from "#http/middleware/logger.ts";
import { isReservedColumnName, NAME_PATTERN } from "#http/name.schema.ts";
import { requireToken } from "#http/openapi/security.ts";
import {
  isTagSetTooLarge,
  MAX_COLUMNS,
  MAX_TABLES,
  MAX_TAG_SET_BYTES,
  MAX_TAG_SETS,
  type WritePlan,
  type Schema,
  type StoragePort,
  type WriteBatch,
} from "#storage/index.ts";
import type {
  Column,
  ColumnName,
  DatabaseName,
  EpochMicroseconds,
  FieldType,
  Table,
  TableName,
} from "#types.ts";
import { dedent } from "#utils.ts";
import { influxErrorHandler, type InfluxVersion } from "./error.ts";
import {
  MAX_ERRORS,
  parseLineProtocol,
  type LpError,
  type LpRow,
  type LpValue,
  type Precision,
} from "./line-protocol.ts";
import {
  InfluxV1ErrorSchema,
  InfluxV2ErrorSchema,
  WriteV1QuerySchema,
  WriteV2QuerySchema,
} from "./write.schema.ts";

export type WritePort = AuthPort & StoragePort<"write">;

const FIELD_TYPES = {
  float: "float64",
  int: "int64",
  uint: "uint64",
  bool: "bool",
} as const satisfies Record<Exclude<LpValue["kind"], "string">, FieldType>;

/** Refused lines named in a 400; the rest are counted. */
const MAX_LISTED = 10;

function nameProblem(what: string, name: string): string | undefined {
  if (!NAME_PATTERN.test(name)) return `${what} ${JSON.stringify(name)} must match ${NAME_PATTERN}`;
  return undefined;
}

function keyProblem(what: string, name: string): string | undefined {
  return isReservedColumnName(name)
    ? `${what} ${JSON.stringify(name)} is reserved`
    : nameProblem(what, name);
}

/** What refuses `row` before its table is read: names, a key twice, a string, an oversized tag set. */
function rowProblem(row: LpRow): string | undefined {
  const problem = nameProblem("measurement", row.measurement);
  if (problem) return problem;
  for (const key of Object.keys(row.tags)) {
    const problem = keyProblem("tag key", key);
    if (problem) return problem;
    if (row.fields.has(key)) return `${JSON.stringify(key)} is both a tag and a field`;
  }
  if (isTagSetTooLarge(row.tags)) return `tag set exceeds ${MAX_TAG_SET_BYTES} bytes`;
  for (const [key, value] of row.fields) {
    const problem = keyProblem("field key", key);
    if (problem) return problem;
    if (value.kind === "string") return `field ${JSON.stringify(key)} is a string, not supported`;
  }
  return undefined;
}

/** The columns `row` names, as it would create them. */
function columnsOf(row: LpRow): Column[] {
  return [
    ...Object.keys(row.tags).map((key): Column => ({
      kind: "tag",
      name: key as ColumnName,
      type: "string",
    })),
    ...[...row.fields].map(([key, { kind }]): Column => {
      assert(kind !== "string", `field ${JSON.stringify(key)} is a string`);
      return { kind: "field", name: key as ColumnName, type: FIELD_TYPES[kind] };
    }),
  ];
}

/** What refuses `row` against `columns`: another kind or type, or too many new ones. */
function columnProblem(columns: Map<string, Column>, row: LpRow): string | undefined {
  let added = 0;
  for (const column of columnsOf(row)) {
    const stored = columns.get(column.name);
    if (!stored) {
      added++;
      continue;
    }
    const key = JSON.stringify(column.name);
    if (stored.kind !== column.kind) {
      return `${key} is a ${stored.kind}, not a ${column.kind}`;
    }
    if (stored.type !== column.type) {
      return `field ${key} is ${column.type}, stored as ${stored.type}`;
    }
  }
  if (added > 0 && columns.size + added > MAX_COLUMNS) {
    return `measurement ${JSON.stringify(row.measurement)} would exceed its limit of ${MAX_COLUMNS} columns`;
  }
  return undefined;
}

/** `rows` without the ones `problem` refuses, which go to `refused`. */
function keep(rows: LpRow[], refused: LpError[], problem: (row: LpRow) => string | undefined) {
  return rows.filter((row) => {
    const message = problem(row);
    if (message) refused.push({ line: row.line, message });
    return message === undefined;
  });
}

function byName(table: Table): Map<string, Column> {
  return new Map(table.columns.map((column) => [column.name, column]));
}

/**
 * The plan for `tables` against `schema`, measurement by measurement. The first line naming a
 * column decides its kind and type; a refused line adds none. Refusals, also of lines exceeding a
 * limit `checkPlan` enforces, go to `report`.
 */
function plan(schema: Schema, tables: Map<TableName, LpRow[]>, refused: LpError[]) {
  const report = [...refused];
  const addTables: Table[] = [];
  const addTableColumns: WritePlan["addTableColumns"] = new Map();
  const addRows: WriteBatch[] = [];
  const existing = new Map(schema.tables.map((t) => [t.name as string, t]));
  for (const [name, measurementRows] of tables) {
    const table = existing.get(name);
    if (!table && existing.size + addTables.length >= MAX_TABLES) {
      const message = `measurement ${JSON.stringify(name)} would exceed the database's limit of ${MAX_TABLES} tables`;
      for (const row of measurementRows) report.push({ line: row.line, message });
      continue;
    }
    const stored = table ? byName(table) : new Map<string, Column>();
    const columns = new Map(stored);
    const rows = keep(measurementRows, report, (row) => {
      const problem = columnProblem(columns, row);
      if (!problem) for (const column of columnsOf(row)) columns.set(column.name, column);
      return problem;
    });
    if (rows.length === 0) continue;

    const added = [...columns.values()].filter((column) => !stored.has(column.name));
    if (!table) addTables.push({ name, columns: added });
    else if (added.length > 0) addTableColumns.set(name, added);

    const fields: WriteBatch["fields"] = new Map();
    rows.forEach((row, i) => {
      for (const [key, { value }] of row.fields) {
        let values = fields.get(key as ColumnName);
        if (!values) fields.set(key as ColumnName, (values = rows.map(() => null)));
        // Strings were refused above.
        values[i] = value as number;
      }
    });
    addRows.push({
      table: name,
      time: rows.map((row) => row.time as EpochMicroseconds),
      tags: rows.map((row) => row.tags),
      fields,
    });
  }
  return { addTables, addTableColumns, addRows, report };
}

/** Parse and store the body in one transaction. 400 if a line or new tag sets were refused. */
async function write(
  c: Context,
  storage: WritePort,
  database: DatabaseName,
  text: string,
  precision: Precision,
): Promise<void> {
  const { rows, errors, complete } = parseLineProtocol(text, {
    precision,
    defaultTime: Date.now() * 1000,
  });
  const early = [...errors];
  const tables = Map.groupBy(keep(rows, early, rowProblem), (row) => row.measurement as TableName);
  let report = early;
  let wouldExceedLimit = new Set<TableName>();
  if (tables.size > 0) {
    const result = await storage.write(database, (s) => plan(s, tables, early));
    report = result.plan.report;
    wouldExceedLimit = result.wouldExceedTagSetLimit;
  }
  if (wouldExceedLimit.size > 0) addLogFields(c, { wouldExceedTagSetLimit: [...wouldExceedLimit] });
  if (report.length === 0 && wouldExceedLimit.size === 0) return;

  report.sort((a, b) => a.line - b.line);
  const listed = [...wouldExceedLimit].map(
    (name) =>
      `measurement ${JSON.stringify(name)}: new tag sets refused, ` +
      `would exceed its limit of ${MAX_TAG_SETS} tag sets`,
  );
  listed.push(...report.slice(0, MAX_LISTED).map((e) => `line ${e.line}: ${e.message}`));
  if (report.length > MAX_LISTED) listed.push(`${report.length - MAX_LISTED} more lines refused`);
  if (!complete) listed.push(`stopped reading after line ${errors.at(-1)!.line}`);
  // "partial write" makes Telegraf's v1 output drop the batch instead of retrying it.
  throw new HTTPException(400, { message: `partial write: ${listed.join("; ")}` });
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** The body as text. */
async function readBody(req: HonoRequest): Promise<string> {
  const body = await req.arrayBuffer();
  try {
    return UTF8.decode(body);
  } catch {
    throw new HTTPException(400, { message: "body is not valid UTF-8" });
  }
}

/** The 400 of a query parameter, thrown so the router's error handler words it. */
function throwInvalid(
  result: { success: true } | { success: false; error: z.ZodError },
): undefined {
  if (result.success) return;
  const message = result.error.issues
    .map((i) => `${z.core.toDotPath(i.path)}: ${i.message}`)
    .join("; ");
  throw new HTTPException(400, { message });
}

const BODY = {
  content: {
    "text/plain": {
      schema: z.string().openapi({
        example:
          "cpu,host=a usage=0.5,count=3i 1700000000000000000\nmem,host=a free=2048u,ok=t 1700000000000000000",
      }),
    },
  },
  description: "Line protocol in UTF-8, optionally compressed with gzip or deflate.",
};

const PARTIAL_WRITE =
  'partial write: line 2: field "uptime_format" is a string, not supported; ' +
  'line 5: field "temp" is int64, stored as float64';

const VERSIONS = {
  v1: {
    operationId: "writeInfluxV1",
    summary: "Write data (v1)",
    query: WriteV1QuerySchema,
    error: InfluxV1ErrorSchema,
    refused: { error: PARTIAL_WRITE },
  },
  v2: {
    operationId: "writeInfluxV2",
    summary: "Write data (v2)",
    query: WriteV2QuerySchema,
    error: InfluxV2ErrorSchema,
    refused: { code: "invalid", message: PARTIAL_WRITE },
  },
};

export function createWriteRoute(storage: WritePort, version: InfluxVersion) {
  const { operationId, summary, query, error: schema, refused } = VERSIONS[version];
  const error = (description: string, example?: object) => ({
    content: { "application/json": { schema, ...(example && { example }) } },
    description,
  });
  const writeData = requireToken(storage, "database:write", {
    schemes: ["Bearer", "Token", "Basic"],
  });
  const router = createRouter();
  router.onError(influxErrorHandler(version));
  router.openapi(
    createOperation(writeData, {
      method: "post",
      path: "/write",
      operationId,
      tags: ["influx"],
      summary,
      description: "The server stores the valid lines, even if it refuses other lines.",
      request: { query, body: BODY },
      responses: {
        204: { description: "The server stored all lines." },
        400: error(
          dedent`
            The server refused a line, a measurement's new tag sets, or a query parameter.
            It lists the measurements whose new tag sets were refused, then the first ${MAX_LISTED} refused lines.
            After ${MAX_ERRORS} lines with syntax errors, the server stops reading.
          `,
          refused,
        ),
        401: error(writeData.problems[401].description),
        403: error(writeData.problems[403].description),
        404: error("The database does not exist."),
        503: {
          ...error("The server cannot write data now. It changed nothing."),
          headers: RETRY_AFTER_HEADER,
        },
      },
    }),
    async (c) => {
      const { database, precision } = c.req.valid("query");
      const authorized = requireDatabase(c, database);
      try {
        await write(c, storage, authorized, await readBody(c.req), precision);
      } catch (err) {
        // Never "database not found": Telegraf's v1 output answers it with CREATE DATABASE, forever.
        if (err instanceof UnknownDatabaseError) {
          throw new HTTPException(404, {
            message: `unknown database "${err.database}"`,
            cause: err,
          });
        }
        throw err;
      }
      return c.body(null, 204);
    },
    throwInvalid,
  );
  return router;
}
