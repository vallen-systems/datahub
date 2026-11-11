import { z } from "@hono/zod-openapi";
import { createPublicOperation, createRouter } from "#http/factory.ts";
import { jsonContent } from "#http/openapi/content.ts";

const HealthResponseSchema = z.object({ status: z.literal("ok") });

export function createHealthRoute() {
  const router = createRouter();

  router.openapi(
    createPublicOperation({
      method: "get",
      path: "/health",
      operationId: "getHealth",
      summary: "Check health",
      responses: {
        200: jsonContent(
          HealthResponseSchema,
          "The server is up. The response does not show if the server can read or write data.",
        ),
      },
    }),
    (c) => c.json({ status: "ok" } as const, 200),
  );

  return router;
}
