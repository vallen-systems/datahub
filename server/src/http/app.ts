import { $ } from "@hono/zod-openapi";
import { registerMcp } from "#http/mcp.ts";
import { registerApiDocs } from "#http/openapi/document.ts";
import { createDatabasesRoute } from "#http/routes/databases/index.ts";
import { createGrafanaRoute } from "#http/routes/grafana/index.ts";
import { createInfluxRoute } from "#http/routes/influx/index.ts";
import { createTokensRoute } from "#http/routes/tokens/index.ts";
import { createVjsonRoute } from "#http/routes/vjson/index.ts";
import type { Logger } from "#logger.ts";
import type { Storage } from "#storage/index.ts";
import { createBaseApp, type AppOptions } from "./factory.ts";
import { createHealthRoute } from "./routes/health.ts";

const API_BASE = "/v1";
const VJSON_BASE = "/upload/vjson/v1";
const INFLUX_BASE = "/influx";

export function createApp(storage: Storage, logger: Logger, options?: AppOptions) {
  // `$` restores the OpenAPIHono type the inherited `.get`/`.all` links erase — around the finished
  // chain, since a mid-chain restore would not survive the next one.
  const app = $(
    createBaseApp(logger, options)
      .route("/", createHealthRoute())
      .route(`${API_BASE}/tokens`, createTokensRoute(storage))
      .route(`${API_BASE}/databases`, createDatabasesRoute(storage))
      .route(`${API_BASE}/grafana`, createGrafanaRoute(storage))
      .route(VJSON_BASE, createVjsonRoute(storage))
      .route(INFLUX_BASE, createInfluxRoute(storage))
      // Deprecated: the two dev endpoints used to be served here. 308 keeps a DELETE a DELETE.
      // Exact paths only — anything else under /dev never existed and must 404, not redirect.
      // The query string goes along: without its `?database=`, the token's only database is hit.
      .all("/dev/timeseriesdata", (c) =>
        c.redirect(`..${VJSON_BASE}/dev/timeseriesdata${new URL(c.req.url).search}`, 308),
      )
      .all("/dev/recreate", (c) =>
        c.redirect(`..${VJSON_BASE}/dev/recreate${new URL(c.req.url).search}`, 308),
      ),
  );
  registerApiDocs(app);
  registerMcp(app, storage);
  return app;
}
