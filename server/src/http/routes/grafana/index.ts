import { createRouter } from "#http/factory.ts";
import { createQueryRoute, type QueryPort } from "./query.ts";

/**
 * Mounts the query endpoint the Grafana data source calls. Every operation is `hide: true`: the
 * document's description promises they stay undocumented. `createRouter()`, not `Hono`, all the
 * same — a plain link would sever the parent chain the `defaultHook` resolves through.
 */
export function createGrafanaRoute(storage: QueryPort) {
  return createRouter().route("/", createQueryRoute(storage));
}
