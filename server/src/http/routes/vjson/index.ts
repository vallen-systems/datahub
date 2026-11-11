import { createRouter } from "#http/factory.ts";
import { createCommandsRoute, type CommandsPort } from "./commands.ts";
import { createDataRoute, type DataPort } from "./data.ts";
import { createDevRoute, type DevPort } from "./dev.ts";
import { createSetupRoute, type SetupPort } from "./setup.ts";

export type VjsonPort = SetupPort & DataPort & CommandsPort & DevPort;

/**
 * Mounting only: each sub-route declares its own guard, /dev a stricter one than the rest.
 *
 * `createRouter()`, not `Hono`: a plain link here would drop the sub-tree from the OpenAPI paths
 * and sever the parent chain the `defaultHook` resolves through.
 */
export function createVjsonRoute(storage: VjsonPort) {
  return createRouter()
    .route("/setup", createSetupRoute(storage))
    .route("/data", createDataRoute(storage))
    .route("/commands", createCommandsRoute(storage))
    .route("/dev", createDevRoute(storage));
}
