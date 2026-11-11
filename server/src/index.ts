import { serve } from "@hono/node-server";
import { createApp } from "#http/app.ts";
import { createLogger } from "#logger.ts";
import { createPools } from "#storage/client.ts";
import { Storage } from "#storage/index.ts";
import { createProvisionedToken } from "./auth.ts";
import env from "./env.ts";
import { DuplicateTokenSecretError } from "./errors.ts";
import type { Milliseconds } from "./types.ts";

const logger = createLogger(env.DATAHUB_LOG_LEVEL);

const pools = createPools(env.DATABASE_URL, {
  connect_timeout: 5,
  queue_timeout: 5,
  onnotice: (notice) => logger.warn({ notice }, "postgres notice"),
  // Never in production, and only when something would read it: `params` holds the bound values of
  // every query, which for an upload is the whole measurement batch.
  debug:
    env.NODE_ENV !== "production" && logger.isLevelEnabled("trace")
      ? (_connection, query, params) => logger.trace({ query, params }, "postgres query")
      : undefined,
});
const storage = new Storage(pools);

try {
  await storage.upsertToken(createProvisionedToken(env.DATAHUB_TOKEN));
  logger.info("provisioned the token from DATAHUB_TOKEN");
} catch (err) {
  if (err instanceof DuplicateTokenSecretError) {
    logger.fatal("DATAHUB_TOKEN matches an existing token's value; use a fresh random value");
  } else {
    logger.fatal({ err }, "could not provision the token from DATAHUB_TOKEN");
  }
  process.exit(1);
}

const app = createApp(storage, logger);

const server = serve(
  {
    fetch: app.fetch,
    port: 8000,
  },
  (info) => {
    logger.info({ port: info.port }, "listening");
  },
);

/** Fits docker's default 10 s stop grace alongside the pools' parallel 5 s `end`. */
const SHUTDOWN_DEADLINE = 4_000 as Milliseconds;

function forceExit() {
  logger.warn("second signal during shutdown; exiting now");
  process.exit(1);
}

function shutdown() {
  // Ahead of this handler, so a second signal exits instead of waiting for the drain.
  process.prependListener("SIGTERM", forceExit);
  process.prependListener("SIGINT", forceExit);

  logger.info("shutting down");

  const deadline = setTimeout(() => {
    logger.warn("in-flight requests outlasted the shutdown deadline; dropping their connections");
    if ("closeAllConnections" in server) server.closeAllConnections();
  }, SHUTDOWN_DEADLINE);

  server.close(() => {
    clearTimeout(deadline);
    void pools
      .end({ timeout: 5 })
      .catch((err: unknown) => logger.error({ err }, "failed to close postgres"))
      .then(() => process.exit(0));
  });
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "uncaught exception");
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  logger.fatal({ err }, "unhandled rejection");
  process.exit(1);
});
