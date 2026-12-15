import { expect } from "vitest";
import { createProvisionedToken } from "#auth.ts";
import { createApp } from "#http/app.ts";
import { SILENT_LOGGER } from "#http/test-utils/index.ts";
import { createPools } from "#storage/client.ts";
import { Storage } from "#storage/index.ts";
import { test as storageTest } from "#storage/test-utils/index.ts";
import { upsertToken } from "#storage/tokens.ts";

/** Stands in for DATAHUB_TOKEN. Any string works: only its hash is stored. */
const PROVISIONED_SECRET = "dh_e2e_provisioned_secret";

type App = ReturnType<typeof createApp>;

export type Client = {
  get(path: string): Promise<Response>;
  post(path: string, body: unknown): Promise<Response>;
  delete(path: string): Promise<Response>;
};

/** A caller holding one credential, calling the real mounted paths. */
export function createClient(app: App, secret: string): Client {
  const headers = { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" };
  // `async`, not a bare return: `app.request` is typed sync-or-async.
  return {
    get: async (path) => app.request(path, { headers }),
    post: async (path, body) =>
      app.request(path, { method: "POST", headers, body: JSON.stringify(body) }),
    delete: async (path) => app.request(path, { method: "DELETE", headers }),
  };
}

/**
 * `test` extended with the real app, plus one client per credential kind.
 *
 * The inherited `sql` wipes after every journey.
 */
export const test = storageTest
  // The server's own pools, so journeys run its connection split.
  .extend("pools", { scope: "worker" }, async ({ postgresUrl }, { onCleanup }) => {
    const pools = createPools(postgresUrl, { queue_timeout: 5 });
    onCleanup(async () => {
      await pools.end();
    });
    return pools;
  })
  .extend("app", async ({ pools }) => createApp(new Storage(pools), SILENT_LOGGER))
  // Re-provisioned per test, with the same upsert the server runs at boot.
  .extend("admin", async ({ app, sql }) => {
    await upsertToken(sql, createProvisionedToken(PROVISIONED_SECRET));
    return createClient(app, PROVISIONED_SECRET);
  })
  // A token for the inherited `database`, minted through the API.
  .extend("upload", async ({ app, admin, database }) => {
    const res = await admin.post("/v1/tokens", {
      name: "uploader",
      databases: [database],
      permissions: ["database:write", "database:reset"],
    });
    expect(res.status).toBe(201);
    const { secret } = await res.json();
    return createClient(app, secret);
  });
