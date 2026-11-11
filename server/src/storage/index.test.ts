import { expect } from "vitest";
import type { DatabaseName } from "#types.ts";
import { createPools, createSqlClient } from "./client.ts";
import { lockDatabase } from "./databases.ts";
import { Storage } from "./index.ts";
import { test } from "./test-utils/index.ts";

test("a lock timeout surfaces as UnavailableError, the cause kept", async ({ sql, database }) => {
  await sql.begin(async (tx) => {
    await lockDatabase(tx, database, "delete");
    await expect(
      new Storage({ shared: sql, leased: sql }).deleteDatabase(database),
    ).rejects.toMatchObject({
      name: "UnavailableError",
      cause: { code: "55P03" },
    });
  });
});

test("plain queries don't queue behind a full leased pool", async ({ postgresUrl }) => {
  const pools = createPools(postgresUrl, { queue_timeout: 2 });
  const { leased } = pools;
  const storage = new Storage(pools);
  const held = await Promise.all(
    Array.from({ length: leased.options.max }, () => leased.reserve()),
  );
  try {
    const lease = storage.deleteDatabase("none" as DatabaseName);
    await expect.poll(() => leased.stats.waiting).toBe(1);

    await storage.resolveToken(new Uint8Array(32));

    await expect(lease).rejects.toMatchObject({
      name: "UnavailableError",
      cause: { code: "QUEUE_TIMEOUT" },
    });
  } finally {
    for (const connection of held) connection.release();
    await pools.end();
  }
});

test("a busy shared pool queues plain queries instead of pipelining them", async ({
  postgresUrl,
}) => {
  const pools = createPools(postgresUrl, { queue_timeout: 0.2 });
  const { shared } = pools;
  try {
    await Promise.all([shared`SELECT 1`, shared`SELECT 1`]);
    await expect.poll(() => shared.stats.connections).toBe(2);
    const sleeps = Promise.all([shared`SELECT pg_sleep(0.5)`, shared`SELECT pg_sleep(0.5)`]);

    await expect(new Storage(pools).listDatabases()).rejects.toMatchObject({
      name: "UnavailableError",
      cause: { code: "QUEUE_TIMEOUT" },
    });
    await sleeps;
  } finally {
    await pools.end();
  }
});

test("an ended pool surfaces as UnavailableError", async () => {
  const sql = createSqlClient("postgres://user:pass@localhost:1/db", {});
  await sql.end();
  await expect(new Storage({ shared: sql, leased: sql }).listDatabases()).rejects.toMatchObject({
    name: "UnavailableError",
    cause: { code: "CONNECTION_ENDED" },
  });
});
