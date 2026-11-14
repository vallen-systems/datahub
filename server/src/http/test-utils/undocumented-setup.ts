import type { RouteConfig } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import assert from "node:assert/strict";
import { afterAll, expect, vi } from "vitest";

// Every 4xx/5xx a test gets from an operation must be documented with its media type.
// 499 (client gone) and 500 (a bug) never are.
const undocumented = new Set<string>();

function undocumentedErrors(route: RouteConfig): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const { status, headers } = c.res;
    if (status < 400 || status === 499 || status === 500) return;
    const type = headers.get("Content-Type")?.split(";")[0] ?? "";
    const content = (route.responses[status] as { content?: object } | undefined)?.content;
    if (!(type in (content ?? {}))) {
      const test = expect.getState().currentTestName;
      undocumented.add(`${c.req.method} ${c.req.routePath} ${status} ${type} (${test})`);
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

afterAll(() => assert.deepEqual([...undocumented], []));
