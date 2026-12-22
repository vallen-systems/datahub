import { createOperation, createRouter } from "#http/factory.ts";
import { requireDatabase, LEGACY_UPLOAD_HEADER, type AuthPort } from "#http/middleware/auth.ts";
import { jsonContent, jsonContentRequired, problemContent } from "#http/openapi/content.ts";
import { requireToken } from "#http/openapi/security.ts";
import type { StoragePort } from "#storage/index.ts";
import { DatabaseQuerySchema } from "./common.schema.ts";
import { hasSetup, parseSetup, serializeSetup, SetupExistsError } from "./converters.ts";
import { problemExamples, toHttpException, UNKNOWN_DATABASE } from "./error.ts";
import { CreateSetupResponseSchema, SetupReadSchema, SetupSchema } from "./setup.schema.ts";

export type SetupPort = AuthPort & StoragePort<"getSchema" | "write">;

export function createSetupRoute(storage: SetupPort) {
  const router = createRouter();
  const databaseWrite = requireToken(storage, "database:write", {
    legacyHeader: LEGACY_UPLOAD_HEADER,
  });

  router.openapi(
    createOperation(databaseWrite, {
      method: "get",
      path: "/",
      operationId: "getSetup",
      tags: ["vjson"],
      summary: "Read the current setup",
      request: { query: DatabaseQuerySchema },
      responses: {
        200: jsonContent(
          SetupReadSchema,
          "The setup of the database. It is empty if there is no setup or no database.",
        ),
      },
    }),
    async (c) => {
      const database = requireDatabase(c, c.req.valid("query").database);
      return c.json(serializeSetup(await storage.getSchema(database)), 200);
    },
  );

  router.openapi(
    createOperation(databaseWrite, {
      method: "post",
      path: "/",
      operationId: "createSetup",
      tags: ["vjson"],
      summary: "Create the initial setup",
      description:
        "Send this once, before the first data. To change the setup later, use `POST /upload/vjson/v1/commands`.",
      request: {
        query: DatabaseQuerySchema,
        body: jsonContentRequired(SetupSchema, "The attributes and virtual channels to create."),
      },
      responses: {
        201: jsonContent(CreateSetupResponseSchema, "The numbers of new objects."),
        409: problemContent(
          409,
          "The database already has tables or attributes, or a virtual channel has an attribute twice.",
          problemExamples("setup-exists", "duplicate-virtual-channel-attribute"),
        ),
        404: UNKNOWN_DATABASE,
        422: problemContent(
          422,
          "A virtual channel uses an undeclared attribute, an attribute other than `AbsDateTime` has the type `dateTime`, or the setup would exceed the limit of virtual channels or of attributes per virtual channel.",
          problemExamples(
            "unknown-attribute",
            "unsupported-type",
            "virtual-channel-limit",
            "virtual-channel-attribute-limit",
          ),
        ),
      },
    }),
    async (c) => {
      const setup = c.req.valid("json");
      const database = requireDatabase(c, c.req.valid("query").database);

      try {
        const { attributes, tables } = parseSetup(setup);
        await storage.write(database, (schema) => {
          if (hasSetup(schema)) throw new SetupExistsError();
          return { addAttributes: attributes, addTables: tables };
        });

        return c.json(
          {
            attributes: attributes.length + 1, // include AbsDateTime
            virtualChannels: tables.length,
          },
          201,
        );
      } catch (err) {
        throw toHttpException(err);
      }
    },
  );

  return router;
}
