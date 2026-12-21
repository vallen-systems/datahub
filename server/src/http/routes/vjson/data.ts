import { UnknownTableError } from "#errors.ts";
import { createOperation, createRouter } from "#http/factory.ts";
import { requireDatabase, LEGACY_UPLOAD_HEADER, type AuthPort } from "#http/middleware/auth.ts";
import { addLogFields } from "#http/middleware/logger.ts";
import { jsonContent, jsonContentRequired } from "#http/openapi/content.ts";
import { requireToken } from "#http/openapi/security.ts";
import { MAX_TAG_SETS, type WriteBatch, type Schema, type StoragePort } from "#storage/index.ts";
import type { EpochMicroseconds, Table, TableName, TagSet } from "#types.ts";
import { toEpochMicroseconds } from "#utils.ts";
import { DatabaseQuerySchema } from "./common.schema.ts";
import {
  UploadDataRequestSchema,
  UploadDataResponseSchema,
  type UploadDataResponse,
} from "./data.schema.ts";
import { toHttpException, UNKNOWN_DATABASE, vjsonProblem } from "./error.ts";

export type DataPort = AuthPort & StoragePort<"write">;

type Channel = { time: EpochMicroseconds[]; rows: (number | null)[][] };

/** Every column takes a slot, tags included; a null tag value leaves the key out. */
function toBatch(table: Table, time: EpochMicroseconds[], rows: (number | null)[][]): WriteBatch {
  const slots = [...table.columns.entries()];
  const tagSlots = slots.filter(([, c]) => c.kind === "tag");
  const tagSet = (row: (number | null)[]): TagSet => {
    const set: TagSet = {};
    for (const [i, c] of tagSlots) {
      const value = row[i];
      if (value !== null) set[c.name] = String(value);
    }
    return set;
  };
  return {
    table: table.name,
    time,
    fields: new Map(
      slots.filter(([, c]) => c.kind === "field").map(([i, c]) => [c.name, rows.map((r) => r[i]!)]),
    ),
    tags: tagSlots.length === 0 ? undefined : rows.map(tagSet),
  };
}

/** One batch per writable channel, in request order; a channel's problem goes in `report`. */
function plan(schema: Schema, channels: Map<TableName, Channel>) {
  const report = new Map<TableName, string>();
  const addRows: WriteBatch[] = [];
  const tables = new Map(schema.tables.map((t) => [t.name as string, t]));
  for (const [id, { time, rows }] of channels) {
    const table = tables.get(id);
    const bad = table && rows.find((row) => row.length !== table.columns.length);
    if (!table) {
      report.set(id, vjsonProblem(new UnknownTableError(id))!.message);
    } else if (bad) {
      report.set(
        id,
        `virtual channel "${id}" takes ${table.columns.length} values per data row, ` +
          `but a row has ${bad.length}`,
      );
    } else {
      addRows.push(toBatch(table, time, rows));
    }
  }
  return { addRows, report };
}

export function createDataRoute(storage: DataPort) {
  const router = createRouter();
  const databaseWrite = requireToken(storage, "database:write", {
    legacyHeader: LEGACY_UPLOAD_HEADER,
  });

  router.openapi(
    createOperation(databaseWrite, {
      method: "post",
      path: "/",
      operationId: "uploadData",
      tags: ["vjson"],
      summary: "Write data",
      request: {
        query: DatabaseQuerySchema,
        body: jsonContentRequired(UploadDataRequestSchema, "The rows to store."),
      },
      responses: {
        201: jsonContent(UploadDataResponseSchema, "The result for each virtual channel."),
        404: UNKNOWN_DATABASE,
      },
    }),
    async (c) => {
      const { data } = c.req.valid("json");
      const database = requireDatabase(c, c.req.valid("query").database);
      addLogFields(c, { database });

      // Grouped by channel, still row-shaped: the transpose needs the channel's column names.
      const channels = new Map<TableName, Channel>();
      for (const [vcId, time, ...values] of data) {
        let channel = channels.get(vcId);
        if (!channel) channels.set(vcId, (channel = { time: [], rows: [] }));
        channel.time.push(toEpochMicroseconds(time));
        channel.rows.push(values);
      }

      const ids = [...channels.keys()];
      const result = Object.create(null) as UploadDataResponse;
      if (ids.length === 0) return c.json(result, 201);

      const {
        plan: planned,
        addedRows,
        wouldExceedTagSetLimit,
      } = await storage
        .write(database, (s) => plan(s, channels))
        .catch((err: unknown) => {
          throw toHttpException(err);
        });
      for (const id of ids) {
        const error = wouldExceedTagSetLimit.has(id)
          ? `virtual channel "${id}" would exceed its limit of ${MAX_TAG_SETS} tag sets; ` +
            `stored ${addedRows.get(id)!} rows under its existing tag sets`
          : planned.report.get(id);
        // A channel left out of `report` has a batch, so a count.
        result[id] = error === undefined ? { success: addedRows.get(id)! } : { error };
      }
      addLogFields(c, { channels: result });
      return c.json(result, 201);
    },
  );

  return router;
}
