import { UnknownTableError } from "#errors.ts";
import { createOperation, createRouter } from "#http/factory.ts";
import { requireDatabase, LEGACY_UPLOAD_HEADER, type AuthPort } from "#http/middleware/auth.ts";
import { jsonContent, jsonContentRequired, problemContent } from "#http/openapi/content.ts";
import { requireToken } from "#http/openapi/security.ts";
import type { Schema, StoragePort } from "#storage/index.ts";
import type { Attribute, Column, Table, TableName } from "#types.ts";
import {
  ApplyCommandsRequestSchema,
  ApplyCommandsResponseSchema,
  type Command,
} from "./commands.schema.ts";
import { DatabaseQuerySchema } from "./common.schema.ts";
import {
  hasSetup,
  NoSetupError,
  parseAttribute,
  parseColumns,
  parseVirtualChannel,
  type AttributeDict,
} from "./converters.ts";
import { problemExamples, toHttpException, UNKNOWN_DATABASE } from "./error.ts";

const COMMAND_ORDER: Record<Command["cmdName"], number> = {
  addAttribute: 0,
  addVirtualChannel: 1,
  addVirtualChannelAttributes: 2,
};

export type CommandsPort = AuthPort & StoragePort<"write">;

/** Sorted by kind, each parsed against the schema plus the commands before it. */
function toPlan(schema: Schema, commands: Command[]) {
  const sorted = [...commands].sort((a, b) => COMMAND_ORDER[a.cmdName] - COMMAND_ORDER[b.cmdName]);
  const dict: AttributeDict = new Map(schema.attributes.map((a) => [a.name, a]));
  const tables = new Map(schema.tables.map((t) => [t.name as string, t]));
  const addAttributes: Attribute[] = [];
  const addTables: Table[] = [];
  const addTableColumns = new Map<TableName, Column[]>();
  for (const cmd of sorted) {
    switch (cmd.cmdName) {
      case "addAttribute": {
        const attribute = parseAttribute(cmd.attributeId, cmd);
        addAttributes.push(attribute);
        dict.set(attribute.name, attribute);
        break;
      }
      case "addVirtualChannel": {
        const table = parseVirtualChannel(cmd.virtualChannelId, cmd, dict);
        addTables.push(table);
        tables.set(table.name, table);
        break;
      }
      case "addVirtualChannelAttributes": {
        const table = tables.get(cmd.virtualChannelId);
        if (!table) throw new UnknownTableError(cmd.virtualChannelId);
        const columns = parseColumns(cmd.attributes, dict, table.properties ?? []);
        addTableColumns.set(table.name, [...(addTableColumns.get(table.name) ?? []), ...columns]);
        break;
      }
    }
  }
  return { addAttributes, addTables, addTableColumns };
}

export function createCommandsRoute(storage: CommandsPort) {
  const router = createRouter();
  const databaseWrite = requireToken(storage, "database:write", {
    legacyHeader: LEGACY_UPLOAD_HEADER,
  });

  router.openapi(
    createOperation(databaseWrite, {
      method: "post",
      path: "/",
      operationId: "applyCommands",
      tags: ["vjson"],
      summary: "Extend the existing setup",
      description: "Add attributes and virtual channels. Send the setup first.",
      request: {
        query: DatabaseQuerySchema,
        body: jsonContentRequired(ApplyCommandsRequestSchema, "Commands to apply."),
      },
      responses: {
        201: jsonContent(ApplyCommandsResponseSchema, "The numbers of applied commands."),
        404: UNKNOWN_DATABASE,
        409: problemContent(
          409,
          "There is no setup, an attribute or virtual channel already exists, or a virtual channel would have an attribute twice.",
          problemExamples(
            "no-setup",
            "duplicate-attribute",
            "duplicate-virtual-channel",
            "duplicate-virtual-channel-attribute",
          ),
        ),
        422: problemContent(
          422,
          "A command uses an attribute or virtual channel that does not exist, an attribute other than `AbsDateTime` has the type `dateTime`, or the commands would exceed the limit of virtual channels or of attributes per virtual channel.",
          problemExamples(
            "unknown-attribute",
            "unknown-virtual-channel",
            "unsupported-type",
            "virtual-channel-limit",
            "virtual-channel-attribute-limit",
          ),
        ),
      },
    }),
    async (c) => {
      const { commands } = c.req.valid("json");
      const database = requireDatabase(c, c.req.valid("query").database);

      try {
        await storage.write(database, (s) => {
          if (!hasSetup(s)) throw new NoSetupError();
          return toPlan(s, commands);
        });
      } catch (err) {
        throw toHttpException(err);
      }

      const counts: Record<Command["cmdName"], number> = {
        addAttribute: 0,
        addVirtualChannel: 0,
        addVirtualChannelAttributes: 0,
      };
      for (const cmd of commands) {
        counts[cmd.cmdName]++;
      }

      return c.json(counts, 201);
    },
  );

  return router;
}
