import type postgres from "postgres";
import { describe, expect, vi } from "vitest";
import { QueryAbortedError, QueryTimeoutError } from "#errors.ts";
import type { Milliseconds } from "#types.ts";
import {
  abortable,
  createSqlClient,
  isTransientError,
  openTransaction,
  withStatementTimeout,
} from "./client.ts";
import { listDatabases } from "./databases.ts";
import { busyBackends, test } from "./test-utils/index.ts";

const SLEEP = "SELECT pg_sleep(10)";

/**
 * Block until `query` is running on the server. Cancelling any earlier takes a different
 * postgres.js path — the query is dropped from the send queue and rejected locally — instead of
 * the CancelRequest over a second connection this exercises.
 */
function waitForServerQuery(sql: postgres.Sql, query: string): Promise<unknown> {
  return vi.waitUntil(
    async () =>
      (
        await sql`
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND state = 'active' AND query = ${query}
        `
      ).length,
    { timeout: 5_000, interval: 20 },
  );
}

describe("abortable", () => {
  test("returns the rows when there is no signal", async ({ sql }) => {
    expect(await abortable(sql.unsafe("SELECT 1 AS n"), undefined)).toEqual([{ n: 1 }]);
  });

  test("rejects with the signal's reason when the signal already fired", async ({ sql }) => {
    // The query stays unawaited and so never reaches the server; nothing is left to cancel.
    const err = await abortable(sql.unsafe("SELECT 1"), AbortSignal.abort("gone")).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(QueryAbortedError);
    expect((err as QueryAbortedError).reason).toBe("gone");
  });

  test("cancels a query already running on the server", async ({ sql }) => {
    const controller = new AbortController();
    const result = sql.begin((tx) => abortable(tx.unsafe(SLEEP), controller.signal));

    await waitForServerQuery(sql, SLEEP);
    controller.abort();

    await expect(result).rejects.toThrow(QueryAbortedError);
    // Smoke check: the transaction rolled back and released its connection to the pool.
    expect(await sql`SELECT 1 AS n`).toEqual([{ n: 1 }]);
  });

  test("reports the abort even when the query wins the race", async ({ sql }) => {
    const controller = new AbortController();
    const result = sql.begin((tx) => {
      const pending = tx.unsafe("SELECT 1 AS n");
      // Aborts in the same microtask checkpoint the query resolves in, before abortable reaches
      // its cleanup.
      void pending.then(
        () => controller.abort(),
        () => {},
      );
      return abortable(pending, controller.signal);
    });

    // Rows coming back must always mean the signal never fired, so callers never re-check it.
    await expect(result).rejects.toThrow(QueryAbortedError);
  });

  test("swallows a cancel that never reaches the server", async () => {
    // Faked: the server cannot stage a cancel that fails to connect. The real assertion is that
    // nothing escapes — index.ts exits on `unhandledRejection`, and vitest fails on a stray one.
    const pending = Object.assign(Promise.reject(new Error("connection destroyed")), {
      cancel: () => Promise.reject(new Error("ECONNREFUSED")),
    });
    const controller = new AbortController();
    const result = abortable(pending, controller.signal);
    // After `abortable` has the listener on: an abort before that one sends no cancel at all.
    controller.abort();
    await expect(result).rejects.toThrow(QueryAbortedError);
  });
});

describe("isTransientError", () => {
  const withCode = (code: string) => Object.assign(new Error(code), { code });

  test.for([
    ["a driver code", withCode("CONNECTION_CLOSED"), true],
    ["a retryable SQLSTATE", withCode("57P01"), true],
    ["a lock timeout", withCode("55P03"), true],
    ["a lasting SQLSTATE", withCode("08P01"), false],
    ["a lasting socket error", withCode("EACCES"), false],
    ["no code", new Error("kaboom"), false],
  ] as const)("%s", ([, err, expected]) => {
    expect(isTransientError(err)).toBe(expected);
  });

  // `localhost` resolves to two addresses, so Node refuses with an `AggregateError`.
  test("a refused connection", async () => {
    await using sql = createSqlClient("postgres://user:pass@localhost:1/db");
    expect(
      isTransientError(await listDatabases(sql, "*", { limit: 1 }).catch((err: unknown) => err)),
    ).toBe(true);
  });
});

describe("withStatementTimeout", () => {
  test("reports the server-side expiry as QueryTimeoutError", async ({ sql }) => {
    await expect(
      withStatementTimeout(sql, 50 as Milliseconds, (tx) => tx.unsafe("SELECT pg_sleep(5)")),
    ).rejects.toThrow(QueryTimeoutError);
  });

  test("reports a cancel as QueryAbortedError", async ({ sql }) => {
    const controller = new AbortController();
    const result = withStatementTimeout(sql, 30_000 as Milliseconds, (tx) =>
      abortable(tx.unsafe(SLEEP), controller.signal),
    );

    await waitForServerQuery(sql, SLEEP);
    controller.abort();

    await expect(result).rejects.toThrow(QueryAbortedError);
  });
});

describe("openTransaction", () => {
  const MODE = "read write";

  test("stays open until disposed, which rolls it back", async ({ sql }) => {
    const open = await openTransaction(sql, MODE);
    await open.tx`CREATE TABLE held ()`;
    expect(await busyBackends(sql)).toHaveLength(1);
    await open[Symbol.asyncDispose]();
    expect(await busyBackends(sql)).toEqual([]);
    expect(await sql`SELECT to_regclass('held') AS held`).toEqual([{ held: null }]);
  });

  test("disposing resolves after the connection was lost", async ({ sql }) => {
    const open = await openTransaction(sql, MODE);
    await sql`
      SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND xact_start IS NOT NULL
    `;
    await open[Symbol.asyncDispose]();
    expect(await sql`SELECT 1 AS one`).toEqual([{ one: 1 }]);
  });
});

describe("createSqlClient", () => {
  test("reads a timestamptz as an Instant, microseconds intact", async ({ sql }) => {
    const [{ t }] = await sql<[{ t: Temporal.Instant }]>`
      SELECT '2020-01-21T12:50:23.123456Z'::timestamptz AS t
    `;
    expect(t).toBeInstanceOf(Temporal.Instant);
    // The driver's own parser is `new Date(x)`, which lands on ...23.123Z.
    expect(t.toString()).toBe("2020-01-21T12:50:23.123456Z");
  });

  test.for([
    "2020-01-21T12:50:23Z",
    "2020-01-21T12:50:23.1Z",
    "2020-01-21T12:50:23.123Z",
    "2020-01-21T12:50:23.123456Z",
  ])("round-trips %s", async (iso, { sql }) => {
    const [{ t }] = await sql<[{ t: Temporal.Instant }]>`
      SELECT ${Temporal.Instant.from(iso)}::timestamptz AS t
    `;
    expect(t.toString()).toBe(iso);
  });

  test("leaves a sub-microsecond tail, postgres rounds it", async ({ sql }) => {
    // The column's ceiling, so the column enforces it. Refusing here would be the driver
    // overruling a write SQL defines. `InstantSchema` caps requests, so the only instants that
    // reach this are the ones the process mints itself.
    const ns = Temporal.Instant.from("2020-01-21T12:50:23.123456789Z");
    const [{ t }] = await sql<[{ t: Temporal.Instant }]>`SELECT ${ns}::timestamptz AS t`;
    expect(t.toString()).toBe("2020-01-21T12:50:23.123457Z");
  });

  test("reads a timestamptz[] element-wise", async ({ sql }) => {
    // What the query path actually reads: `storage/query/` returns its time bins through `array_agg`.
    // The array OID is never registered by hand — postgres.js derives it from the element parser.
    const [{ times }] = await sql<[{ times: Temporal.Instant[] }]>`
      SELECT array_agg(t ORDER BY t) AS times
      FROM (VALUES ('2020-01-21T12:50:23.000001Z'::timestamptz),
                   ('2020-01-21T12:50:23.999999Z')) AS v(t)
    `;
    expect(times.map(String)).toEqual([
      "2020-01-21T12:50:23.000001Z",
      "2020-01-21T12:50:23.999999Z",
    ]);
  });

  test.for([0, 7, -7, 999_999_999_999_999, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER])(
    "reads int8 %d as a number",
    async (n, { sql }) => {
      const [{ v }] = await sql<[{ v: number }]>`SELECT ${String(n)}::int8 AS v`;
      expect(v).toBe(n);
    },
  );

  test.for(["9007199254740992", "-9007199254740992"])(
    "refuses int8 %s, past a safe integer",
    async (raw, { sql }) => {
      await expect(sql`SELECT ${raw}::int8 AS v`).rejects.toThrow(RangeError);
    },
  );

  test("reads an int8[] element-wise", async ({ sql }) => {
    const [{ vs }] = await sql<[{ vs: number[] }]>`
      SELECT ARRAY[-9007199254740991, 0, 9007199254740991]::int8[] AS vs
    `;
    expect(vs).toEqual([Number.MIN_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER]);
    await expect(sql`SELECT ARRAY[9007199254740992]::int8[] AS vs`).rejects.toThrow(RangeError);
  });

  test("pins DateStyle over both the server's default and the caller", async ({ postgresUrl }) => {
    // `Instant.from` reads ISO output and nothing else, so the parser is only as good as this.
    await using sql = createSqlClient(postgresUrl, {
      max: 1,
      connection: { DateStyle: "SQL, DMY" },
    });
    expect(await sql`SHOW DateStyle`).toEqual([{ DateStyle: "ISO, MDY" }]);
  });
});
