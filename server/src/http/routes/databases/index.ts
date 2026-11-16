import { z } from "@hono/zod-openapi";
import { hasDatabase } from "#auth.ts";
import {
  ColumnKindError,
  DuplicateDatabaseError,
  QueryAbortedError,
  UnknownColumnError,
  UnknownDatabaseError,
  UnknownTableError,
} from "#errors.ts";
import { asHttpError } from "#http/error.ts";
import { CODE_SAMPLES, createOperation, createRouter, MCP_TOOL } from "#http/factory.ts";
import { requireDatabase, type AuthPort } from "#http/middleware/auth.ts";
import { addLogFields } from "#http/middleware/logger.ts";
import { jsonContent, jsonContentRequired, problemContent } from "#http/openapi/content.ts";
import { requireToken } from "#http/openapi/security.ts";
import { streamChunks } from "#http/stream.ts";
import type { StoragePort } from "#storage/index.ts";
import { dedent } from "#utils.ts";
import { csv, json } from "./encoders.ts";
import {
  CreateDatabaseRequestSchema,
  DatabaseListSchema,
  DatabaseParamsSchema,
  DatabaseSchema,
  DataCsvSchema,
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

/** Keyed by `format`; a format missing here fails typecheck at the lookup. */
const ENCODERS = { json, csv };

const CSV_URL = "https://<host>/v1/databases/{database}/tables/{table}/data?from=…&to=…&format=csv";

const READ_DATA_CODE_SAMPLES = [
  {
    lang: "python",
    label: "pandas",
    source: dedent`
      import pandas as pd

      df = pd.read_csv(
          "${CSV_URL}",
          storage_options={"Authorization": "Bearer …"},
          parse_dates=["time"],
      )
    `,
  },
  {
    lang: "sql",
    label: "DuckDB",
    source: dedent`
      CREATE SECRET (TYPE http, BEARER_TOKEN '…');
      SELECT * FROM read_csv('${CSV_URL}');
    `,
  },
  {
    lang: "plaintext",
    label: "Excel (Power Query)",
    source: dedent`
      let
        Source = Csv.Document(Web.Contents("${CSV_URL}", [Headers=[Authorization="Bearer …"]]), [Delimiter=",", Encoding=65001, QuoteStyle=QuoteStyle.Csv]),
        Table = Table.PromoteHeaders(Source, [PromoteAllScalars=true])
      in
        Table
    `,
  },
];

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
        404: UNKNOWN_TABLE,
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
        Each row holds \`time\`, then the tags, then the fields. A missing value is \`null\`.
        Rows are sorted by time, then by tag set.
        With \`select\`, only those fields are returned, and only the rows that have one of them.
        \`time\` is UTC with 6 fractional digits.
        If the read fails after its first row, the body ends early. A cut CSV still parses, so trust it only when the client reports no error.
        There is no row limit. For long ranges, read in parts.
      `,
      request: { params: TableParamsSchema, query: ReadDataQuerySchema },
      responses: {
        200: {
          description: "The rows in the range.",
          content: {
            "application/json": { schema: DataRowsSchema },
            "text/csv": { schema: DataCsvSchema },
          },
        },
        404: UNKNOWN_TABLE,
        422: problemContent(422, "A `select` entry is unknown or not a field.", {
          "not-a-field": { detail: "Not a field: hits/CHAN" },
          "unknown-column": { detail: "Unknown column: hits/RMSS" },
        }),
      },
      [CODE_SAMPLES]: READ_DATA_CODE_SAMPLES,
    }),
    async (c) => {
      const { database: requested, table } = c.req.valid("param");
      const { from, to, select, format } = c.req.valid("query");
      const database = requireDatabase(c, requested);
      try {
        const result = await storage.read({ database, table, range: { from, to }, select });
        const encoder = ENCODERS[format];
        const headers = { "Content-Type": encoder.contentType };
        // Hono routes HEAD here and drops the body. HTTP clients probe with one before a GET.
        if (c.req.method === "HEAD") {
          await result.rows.return();
          return c.body(null, 200, headers);
        }
        // Before the 200: a query that fails to start answers 503.
        const first = await result.rows.next();
        // node-server never cancels a closed socket's body: the rows would hold their connection.
        const { signal } = c.req.raw;
        if (signal.aborted) {
          await result.rows.return();
          throw new QueryAbortedError(signal.reason);
        }
        const rows = (async function* () {
          // An encoder that throws on the first row ends only this wrapper.
          try {
            if (!first.done) yield first.value;
            yield* result.rows;
          } finally {
            await result.rows.return();
          }
        })();
        return c.body(streamChunks(result.rows, encoder.encode({ ...result, rows })), 200, headers);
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
