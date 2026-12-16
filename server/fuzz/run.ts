import { serve } from "@hono/node-server";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import {
  getContainerRuntimeClient,
  getReaper,
  LABEL_TESTCONTAINERS_SESSION_ID,
} from "testcontainers";
import { createProvisionedToken } from "#auth.ts";
import { createApp } from "#http/app.ts";
import { createLogger } from "#logger.ts";
import { createPools } from "#storage/client.ts";
import { Storage } from "#storage/index.ts";
import { migrate, startPostgres } from "#storage/test-utils/postgres.ts";
import type { DatabaseName } from "#types.ts";

const IMAGE = "datahub-fuzz";
execFileSync("docker", ["build", "--quiet", "--tag", IMAGE, import.meta.dirname], {
  stdio: ["ignore", "ignore", "inherit"],
});

/** A function, so its resources are disposed, even on a throw, before `process.exit`. */
async function run(): Promise<number | null> {
  await using postgres = await startPostgres();
  migrate(postgres.url);
  await using pools = createPools(postgres.url);
  const storage = new Storage(pools);
  const secret = randomBytes(32).toString("hex");
  await storage.upsertToken(createProvisionedToken(secret));
  // The `query.database` of schemathesis.toml.
  await storage.createDatabase("fuzz" as DatabaseName);

  await using server = serve({ fetch: createApp(storage, createLogger("silent")).fetch, port: 0 });
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;

  const { sessionId } = await getReaper(await getContainerRuntimeClient());
  const schemathesis = spawn(
    "docker",
    [
      "run",
      "--rm",
      "--add-host=host.docker.internal:host-gateway",
      // Ryuk reaps the container if node is killed.
      `--label=${LABEL_TESTCONTAINERS_SESSION_ID}=${sessionId}`,
      IMAGE,
      `http://host.docker.internal:${port}/openapi.json`,
      "-H",
      `Authorization: Bearer ${secret}`,
      ...process.argv.slice(2),
    ],
    { stdio: "inherit" },
  );
  const [code] = (await once(schemathesis, "exit")) as [number | null];
  return code;
}

process.exit((await run()) ?? 1);
