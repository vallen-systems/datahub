import { expect, vi } from "vitest";
import { createApp } from "#http/app.ts";
import { SILENT_LOGGER, listen } from "#http/test-utils/index.ts";
import type { SqlClient } from "#storage/client.ts";
import { Storage } from "#storage/index.ts";
import { busyBackends, fillBatches, untilBlocked } from "#storage/test-utils/index.ts";
import type { Milliseconds, TableName } from "#types.ts";
import { test as e2eTest } from "./test-utils.ts";

const T = "t" as TableName;
const RANGE = "from=1970-01-01T00:00:00Z&to=2100-01-01T00:00:00Z";

/** Production's stall timeout, shortened. */
const STALL_TIMEOUT = 1_000 as Milliseconds;

type Get = (path: string, init?: RequestInit) => Promise<Response>;

/** A reader's requests over a real socket: only node-server sees a client leave. */
const test = e2eTest.extend("get", async ({ pools, admin, database }, { onCleanup }) => {
  const minted = await admin.post("/v1/tokens", {
    name: "reader",
    databases: [database],
    permissions: ["database:read"],
  });
  const headers = { Authorization: `Bearer ${(await minted.json()).secret}` };
  const app = createApp(new Storage(pools), SILENT_LOGGER, { stallTimeout: STALL_TIMEOUT });
  const server = await listen(app.fetch);
  onCleanup(() => server[Symbol.asyncDispose]());
  const get: Get = (path, init = {}) => fetch(server.origin + path, { ...init, headers });
  return get;
});

const freed = (sql: SqlClient) =>
  vi.waitUntil(async () => (await busyBackends(sql)).length === 0, { timeout: 5_000, interval: 5 });

test("a client that stops reading loses its socket to the stall timeout, which frees the connection", async ({
  get,
  sql,
  database,
}) => {
  await fillBatches(sql, database, T, 10);
  const res = await get(`/v1/databases/${database}/tables/t/data?${RANGE}`);
  expect(res.status).toBe(200);
  expect(await busyBackends(sql)).toHaveLength(1);
  await freed(sql);
  await expect(res.text()).rejects.toThrow();
});

test("a client that leaves before the headers frees the connection once its fetch ends", async ({
  get,
  sql,
  database,
}) => {
  await fillBatches(sql, database, T, 1);
  const abort = new AbortController();
  await sql.begin(async (tx) => {
    await tx`LOCK TABLE data IN ACCESS EXCLUSIVE MODE`;
    const res = get(`/v1/databases/${database}/tables/t/data?${RANGE}`, { signal: abort.signal });
    await untilBlocked(sql);
    abort.abort();
    await expect(res).rejects.toThrow();
    // Held until the blocked fetch ends.
    expect(await busyBackends(tx)).toHaveLength(1);
  });
  await freed(sql);
});
