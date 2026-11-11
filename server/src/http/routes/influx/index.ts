import { createPublicOperation, createRouter } from "#http/factory.ts";
import { createWriteRoute, type WritePort } from "./write.ts";

export type InfluxPort = WritePort;

/** The InfluxDB write endpoints, v1 and v2 each in its own router: their error bodies differ. */
export function createInfluxRoute(storage: InfluxPort) {
  const router = createRouter();

  // No token, as in InfluxDB 1.x and 2.x.
  router.openapi(
    createPublicOperation({
      method: "get",
      path: "/ping",
      operationId: "pingInflux",
      tags: ["influx"],
      summary: "Ping the server",
      responses: { 204: { description: "The server is up." } },
    }),
    (c) => c.body(null, 204),
  );

  return router
    .route("/", createWriteRoute(storage, "v1"))
    .route("/api/v2", createWriteRoute(storage, "v2"));
}
