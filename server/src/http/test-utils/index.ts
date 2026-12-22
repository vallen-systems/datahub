import { serve } from "@hono/node-server";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import pino from "pino";
import type { Permission, Token, TokenName } from "#auth.ts";
import { planWrite, type WritePlan, type Schema, type Storage } from "#storage/index.ts";
import type { DatabaseName, DatabaseSelection, TableName } from "#types.ts";

/** Every app takes a logger; most tests do not care what it does with the line. */
export const SILENT_LOGGER = pino({ level: "silent" });

/** A logger that keeps its lines, levels named as in production: `silent` does not muzzle pino. */
export function captureLogger() {
  const lines: Record<string, unknown>[] = [];
  const logger = pino(
    { level: "trace", formatters: { level: (label) => ({ level: label }) } },
    { write: (line) => void lines.push(JSON.parse(line)) },
  );
  return { logger, lines };
}

export const AUTH_HEADER = { Authorization: "Bearer test-token" };

export function createTestToken(permissions: Permission[], databases: string[] | "*"): Token {
  return {
    name: "test-token" as TokenName,
    databases: databases as DatabaseSelection,
    createdAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
    permissions: [...permissions],
    prefix: "dh_test0",
  };
}

export function compress(text: string, format: CompressionFormat): Promise<ArrayBuffer> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream(format));
  return new Response(stream).arrayBuffer();
}

export type WriteFn = Storage["write"];

/**
 * `write` as storage plans it, on the first of `schemas`, rereading the second (or the first
 * again); each `prepare` runs twice to check it is pure. It returns `addedRows` and
 * `wouldExceedTagSetLimit` as set.
 * Fields are read per call, so tests may reassign them; a set `error` rejects instead.
 */
export function fakeWrite(schemas: Schema[]) {
  const fake = {
    schemas,
    error: undefined as Error | undefined,
    addedRows: new Map<TableName, number>(),
    wouldExceedTagSetLimit: new Set<TableName>(),
    calls: [] as { database: DatabaseName; plan: WritePlan }[],
  };
  const write: WriteFn = async (database, prepare) => {
    if (fake.error !== undefined) throw fake.error;
    const pure: typeof prepare = (schema) => {
      const copy = structuredClone(schema);
      const plan = prepare(copy);
      // A mutated schema could let `checkPlan` pass a plan it should refuse.
      assert.deepStrictEqual(copy, schema, "Impure prepare");
      assert.deepStrictEqual(prepare(structuredClone(schema)), plan, "Impure prepare");
      return plan;
    };
    const plan = await planWrite(
      database,
      fake.schemas[0]!,
      async () => fake.schemas[1] ?? fake.schemas[0]!,
      pure,
    );
    fake.calls.push({ database, plan });
    return {
      plan,
      addedRows: fake.addedRows,
      wouldExceedTagSetLimit: fake.wouldExceedTagSetLimit,
    };
  };
  return Object.assign(fake, {
    write,
    /** The first call's batches, fields as a plain object. */
    batches: () =>
      (fake.calls[0]?.plan.addRows ?? []).map((b) => ({
        ...b,
        fields: Object.fromEntries(b.fields),
      })),
  });
}

/** Serves `fetch` on a free loopback port, over a real socket; disposing closes it. */
export async function listen(
  fetch: (req: Request) => Response | Promise<Response>,
): Promise<{ origin: string } & AsyncDisposable> {
  const server = serve({ fetch, port: 0, hostname: "127.0.0.1" });
  await once(server, "listening");
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async [Symbol.asyncDispose]() {
      if ("closeAllConnections" in server) server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
