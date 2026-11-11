import { z } from "@hono/zod-openapi";
import { hasDatabase } from "#auth.ts";
import {
  ColumnKindError,
  DuplicateDatabaseError,
  UnknownColumnError,
  UnknownDatabaseError,
  UnknownTableError,
} from "#errors.ts";
import { asHttpError } from "#http/error.ts";
import { createOperation, createRouter, MCP_TOOL } from "#http/factory.ts";
import { requireDatabase, type AuthPort } from "#http/middleware/auth.ts";
import { addLogFields } from "#http/middleware/logger.ts";
import { jsonContent, jsonContentRequired, problemContent } from "#http/openapi/content.ts";
import { requireToken } from "#http/openapi/security.ts";
import { streamChunks } from "#http/stream.ts";
import type { ReadResult, ReadRow, StoragePort } from "#storage/index.ts";
import { dedent, fromEpochMicroseconds } from "#utils.ts";
import {
  CreateDatabaseRequestSchema,
  DatabaseListSchema,
  DatabaseParamsSchema,
  DatabaseSchema,
  DataRowsSchema,
  ReadDataQuerySchema,
  TableListSchema,
  TableParamsSchema,
} from "./index.schema.ts";

export type DatabasesPort = AuthPort &
  StoragePort<
    | "listDatabases"
    | "createDatabase"
    | "deleteDatabase"
    | "deleteTable"
    | "listTables"
    | "listTags"
    | "read"
  >;

const UNKNOWN_DATABASE = problemContent(404, "The database does not exist.", {
  "unknown-name": { detail: "Unknown database: plant-a" },
});

const UNKNOWN_TABLE = problemContent(404, "The database or table does not exist.", {
  "unknown-name": { detail: "Unknown database: plant-a" },
  "unknown-table": { detail: "Unknown table: sensors" },
});

/** Characters per enqueued chunk. */
const CHUNK_CHARS = 64 * 1024;

/** Time with fixed width: pandas guesses the format from the first value and refuses a mix. */
function toObject(columns: ReadResult["columns"], [time, ...values]: ReadRow) {
  const row: Record<string, string | number | boolean | null> = {
    time: fromEpochMicroseconds(time).toString({ fractionalSecondDigits: 6 }),
  };
  columns.forEach((column, i) => {
    const value = values[i]!;
    row[column.name] = column.type === "bool" && value !== null ? value !== 0 : value;
  });
  return row;
}

/** A JSON array, row by row. */
async function* jsonChunks({ columns, rows }: ReadResult) {
  let chunk = "[";
  let separator = "";
  for await (const row of rows) {
    chunk += separator + JSON.stringify(toObject(columns, row));
    separator = ",";
    if (chunk.length >= CHUNK_CHARS) {
      yield chunk;
      chunk = "";
    }
  }
  yield `${chunk}]`;
}

export function createDatabasesRoute(storage: DatabasesPort) {
  const router = createRouter();
  const manageDatabases = requireToken(storage, "admin");
  const readDatabases = requireToken(storage, "database:read");

  router.openapi(
    createOperation(manageDatabases, {
      method: "post",
      path: "/",
      operationId: "createDatabase",
      tags: ["databases"],
      summary: "Create a database",
      request: {
        body: jsonContentRequired(CreateDatabaseRequestSchema, "The database to create."),
      },
      responses: {
        201: jsonContent(DatabaseSchema, "The created database."),
        409: problemContent(409, "A database with that name already exists.", {
          "duplicate-name": { detail: "Duplicate database: plant-a" },
        }),
      },
      [MCP_TOOL]: { destructiveHint: false },
    }),
    async (c) => {
      try {
        const database = await storage.createDatabase(c.req.valid("json").name);
        addLogFields(c, { database: database.name });
        return c.json(z.encode(DatabaseSchema, database), 201);
      } catch (err) {
        throw asHttpError(err, { 409: [DuplicateDatabaseError] });
      }
    },
  );

  router.openapi(
    createOperation(readDatabases, {
      method: "get",
      path: "/",
      operationId: "listDatabases",
      tags: ["databases"],
      summary: "List the databases",
      responses: {
        200: jsonContent(DatabaseListSchema, "The token's databases."),
      },
      [MCP_TOOL]: { readOnlyHint: true },
    }),
    async (c) => {
      const databases = (await storage.listDatabases()).filter((db) =>
        hasDatabase(c.var.token, db.name),
      );
      return c.json(z.encode(DatabaseListSchema, databases), 200);
    },
  );

  router.openapi(
    createOperation(manageDatabases, {
      method: "delete",
      path: "/{database}",
      operationId: "deleteDatabase",
      tags: ["databases"],
      summary: "Delete a database",
      description: "Deletes its tables and data.",
      request: { params: DatabaseParamsSchema },
      responses: {
        204: { description: "The database was deleted." },
        404: UNKNOWN_DATABASE,
      },
      [MCP_TOOL]: { destructiveHint: true, idempotentHint: true },
    }),
    async (c) => {
      const database = requireDatabase(c, c.req.valid("param").database);
      try {
        await storage.deleteDatabase(database);
      } catch (err) {
        throw asHttpError(err, { 404: [UnknownDatabaseError] });
      }
      return c.body(null, 204);
    },
  );

  router.openapi(
    createOperation(readDatabases, {
      method: "get",
      path: "/{database}/tables",
      operationId: "listTables",
      tags: ["databases"],
      summary: "List the tables",
      request: { params: DatabaseParamsSchema },
      responses: {
        200: jsonContent(TableListSchema, "The tables and their columns."),
        404: UNKNOWN_DATABASE,
      },
      [MCP_TOOL]: { readOnlyHint: true },
    }),
    async (c) => {
      const database = requireDatabase(c, c.req.valid("param").database);
      try {
        return c.json(z.encode(TableListSchema, await storage.listTables(database)), 200);
      } catch (err) {
        throw asHttpError(err, { 404: [UnknownDatabaseError] });
      }
    },
  );

  router.openapi(
    createOperation(manageDatabases, {
      method: "delete",
      path: "/{database}/tables/{table}",
      operationId: "deleteTable",
      tags: ["databases"],
      summary: "Delete a table",
      description: "Deletes its columns and data.",
      request: { params: TableParamsSchema },
      responses: {
        204: { description: "The table was deleted." },
        404: UNKNOWN_TABLE,
      },
      [MCP_TOOL]: { destructiveHint: true, idempotentHint: true },
    }),
    async (c) => {
      const { database: requested, table } = c.req.valid("param");
      const database = requireDatabase(c, requested);
      try {
        await storage.deleteTable(database, table);
      } catch (err) {
        throw asHttpError(err, { 404: [UnknownDatabaseError, UnknownTableError] });
      }
      return c.body(null, 204);
    },
  );

  router.openapi(
    createOperation(readDatabases, {
      method: "get",
      path: "/{database}/tables/{table}/tags",
      hide: true,
      request: { params: TableParamsSchema },
      responses: {
        200: { description: "The table's tag columns, each with its distinct values." },
      },
    }),
    async (c) => {
      const { database: requested, table } = c.req.valid("param");
      const database = requireDatabase(c, requested);
      try {
        return c.json(await storage.listTags(database, table), 200);
      } catch (err) {
        throw asHttpError(err, { 404: [UnknownDatabaseError, UnknownTableError] });
      }
    },
  );

  router.openapi(
    createOperation(readDatabases, {
      method: "get",
      path: "/{database}/tables/{table}/data",
      operationId: "readData",
      tags: ["databases"],
      summary: "Read a table's data",
      description: dedent`
        Each object is one row: \`time\`, then the tags, then the fields. A missing value is \`null\`.
        The server sorts the rows by time, then by tags.
        With \`select\`, the server returns only those fields, and only the rows that have one of them.
        If the read fails after the \`200\` status, the body is not valid JSON. Retry the read.
        There is no row limit. For long ranges, read in parts.
      `,
      request: { params: TableParamsSchema, query: ReadDataQuerySchema },
      responses: {
        200: jsonContent(DataRowsSchema, "The rows in the range."),
        404: UNKNOWN_TABLE,
        422: problemContent(422, "A `select` entry is not a field.", {
          "not-a-field": { detail: "Not a field: hits/CHAN" },
          "unknown-column": { detail: "Unknown column: hits/RMSS" },
        }),
      },
    }),
    async (c) => {
      const { database: requested, table } = c.req.valid("param");
      const { from, to, select } = c.req.valid("query");
      const database = requireDatabase(c, requested);
      try {
        const result = await storage.read({ database, table, range: { from, to }, select });
        // Hono routes HEAD here and drops the body; `c.body(null)` fails the 200's typing.
        // HTTP clients probe with one before a GET.
        if (c.req.method === "HEAD") {
          await result.rows.return();
          return c.json([], 200);
        }
        // Streamed, so not `c.json`, the only body the 200's typing accepts.
        return c.body(streamChunks(result.rows, jsonChunks(result)), 200, {
          "content-type": "application/json",
        }) as never;
      } catch (err) {
        throw asHttpError(err, {
          404: [UnknownDatabaseError, UnknownTableError],
          422: [UnknownColumnError, ColumnKindError],
        });
      }
    },
  );

  return router;
}
