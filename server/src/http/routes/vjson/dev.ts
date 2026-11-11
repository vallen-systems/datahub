import { createOperation, createRouter } from "#http/factory.ts";
import { requireDatabase, LEGACY_UPLOAD_HEADER, type AuthPort } from "#http/middleware/auth.ts";
import { jsonContent, problemContent } from "#http/openapi/content.ts";
import { requireToken } from "#http/openapi/security.ts";
import type { StoragePort } from "#storage/index.ts";
import { dedent } from "#utils.ts";
import { DatabaseQuerySchema } from "./common.schema.ts";
import { RecreateDatabaseResponseSchema } from "./dev.schema.ts";
import { toHttpException } from "./error.ts";

export type DevPort = AuthPort & StoragePort<"deleteData" | "resetDatabase">;

export function createDevRoute(storage: DevPort) {
  const router = createRouter();
  const databaseReset = requireToken(storage, "database:reset", {
    legacyHeader: LEGACY_UPLOAD_HEADER,
  });

  router.openapi(
    createOperation(databaseReset, {
      method: "delete",
      path: "/timeseriesdata",
      operationId: "deleteTimeseriesData",
      tags: ["vjson"],
      summary: "Delete all data",
      description: "The server keeps the setup. Dashboards stay valid but show no data.",
      request: { query: DatabaseQuerySchema },
      responses: {
        204: { description: "The data was deleted." },
        404: problemContent(404, "The database does not exist."),
      },
    }),
    async (c) => {
      try {
        await storage.deleteData(requireDatabase(c, c.req.valid("query").database));
      } catch (err) {
        throw toHttpException(err);
      }
      return c.body(null, 204);
    },
  );

  router.openapi(
    createOperation(databaseReset, {
      method: "get",
      path: "/recreate",
      operationId: "recreateDatabase",
      tags: ["vjson"],
      summary: "Delete all data and the setup",
      description: dedent`
        The server keeps the database and its tokens.
        If you create the setup again with the same IDs, dashboards continue to work.
      `,
      request: { query: DatabaseQuerySchema },
      responses: {
        200: jsonContent(RecreateDatabaseResponseSchema, "The data and the setup were deleted."),
        404: problemContent(404, "The database does not exist."),
      },
    }),
    async (c) => {
      try {
        await storage.resetDatabase(requireDatabase(c, c.req.valid("query").database));
      } catch (err) {
        throw toHttpException(err);
      }
      // `as const`, or the literal widens to `string` and misses the declared 200 schema.
      return c.json({ message: "recreated" } as const, 200);
    },
  );

  return router;
}
