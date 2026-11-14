import type { RouteConfig } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import assert from "node:assert/strict";
import { afterAll, beforeAll, expect, vi } from "vitest";

// Every 4xx/5xx a test gets from an operation must be documented with its media type.
// 499 (client gone) never is, so it is skipped; a 500 is a bug, so it always fails.
// Unisolated (e2e), a worker reruns this file per test file but keeps the first mocked
// `createRoute`, so every run shares one set.
const shared = globalThis as { undocumented?: Set<string> };
const undocumented = (shared.undocumented ??= new Set());

function undocumentedErrors(route: RouteConfig): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const { status, headers } = c.res;
    if (status < 400 || status === 499) return;
    const type = headers.get("Content-Type")?.split(";")[0] ?? "";
    const content = (route.responses[status] as { content?: object } | undefined)?.content;
    if (!(type in (content ?? {}))) {
      const test = expect.getState().currentTestName;
      undocumented.add(`${c.req.method} ${routePath(c)} ${status} ${type} (${test})`);
    }
  };
}

// Every operation's final config passes through `createRoute`, hidden ones too (they never reach
// the OpenAPI registry), so it is where each operation gets its checks.
vi.mock(import("@hono/zod-openapi"), async (load) => {
  const lib = await load();
  const createRoute: typeof lib.createRoute = (route) =>
    lib.createRoute({
      ...route,
      middleware: [undocumentedErrors(route), ...[route.middleware ?? []].flat()],
    });
  return { ...lib, createRoute };
});

beforeAll(() => undocumented.clear());
afterAll(() => assert.deepEqual([...undocumented], []));
