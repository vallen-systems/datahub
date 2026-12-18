import { z, type OpenAPIHono, type RouteConfig } from "@hono/zod-openapi";
import { createMcpHandler, McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import type { Context, Env } from "hono";
import assert from "node:assert/strict";
import { parsePermissions, permits } from "#auth.ts";
import { MCP_TOOL, type McpToolAnnotations } from "#http/factory.ts";
import { auth, type AuthEnv, type AuthPort } from "#http/middleware/auth.ts";
import pkg from "../../package.json" with { type: "json" };

type ParametersSchema = NonNullable<RouteConfig["request"]>["params"];

function shape(parameters: ParametersSchema) {
  if (!parameters) return {};
  assert(parameters instanceof z.ZodObject, "MCP tools take plain object parameters");
  return parameters.shape;
}

/** Path and query parameters at the top level; the JSON body, if any, under `body`. */
function inputSchema({ request }: RouteConfig) {
  const params = shape(request?.params);
  const query = shape(request?.query);
  const overlap = Object.keys(params).filter((name) => Object.hasOwn(query, name));
  assert(overlap.length === 0, `Path and query parameters overlap: ${overlap.join(", ")}`);
  const media = request?.body?.content["application/json"];
  const body = media && "schema" in media ? media.schema : undefined;
  return z.object({ ...params, ...query, ...(body instanceof z.ZodType ? { body } : {}) });
}

/** Replays the call as an HTTP request against `app`, under the caller's token. */
async function call<E extends Env>(
  app: OpenAPIHono<E>,
  { method, path, request }: RouteConfig,
  { body, ...params }: Record<string, unknown>,
  incoming: Headers | undefined,
): Promise<CallToolResult> {
  const authorization = incoming?.get("authorization");
  assert(authorization, "auth() sets it");
  const query = shape(request?.query);
  const search = new URLSearchParams();
  let url = path;
  for (const [name, value] of Object.entries(params).filter(([, v]) => v !== undefined)) {
    if (Object.hasOwn(query, name)) search.set(name, String(value));
    else url = url.replace(`{${name}}`, encodeURIComponent(String(value)));
  }
  if (search.size > 0) url += `?${search}`;
  const headers: Record<string, string> = { authorization };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await app.request(url, {
    method: method.toUpperCase(),
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json: unknown =
    text && res.headers.get("Content-Type")?.includes("json") ? JSON.parse(text) : undefined;
  return {
    isError: !res.ok,
    content: text ? [{ type: "text", text }] : [],
    // structuredContent must be an object; arrays stay text-only.
    ...(json && typeof json === "object" && !Array.isArray(json)
      ? { structuredContent: json }
      : {}),
  };
}

/** The `MCP_TOOL` operations, as registered with `.openapi()`. */
function tools<E extends Env>(app: OpenAPIHono<E>) {
  return app.openAPIRegistry.definitions.flatMap((d) => {
    if (d.type !== "route") return [];
    const { route } = d;
    const config = route[MCP_TOOL] as McpToolAnnotations | undefined;
    if (!config) return [];
    assert(route.operationId, `MCP tool ${route.method} ${route.path} needs an operationId`);
    const permissions = parsePermissions(route.security?.flatMap(Object.values).flat() ?? []);
    return [{ name: route.operationId, route, config, permissions, schema: inputSchema(route) }];
  });
}

/** `/mcp`: the `MCP_TOOL` operations as MCP tools. Call after mounting all routes. */
export function registerMcp<E extends Env>(app: OpenAPIHono<E>, storage: AuthPort) {
  const list = tools(app);
  const handler = createMcpHandler(({ authInfo }) => {
    assert(authInfo, "/mcp sets it");
    const token = { permissions: parsePermissions(authInfo.scopes) };
    const server = new McpServer({ name: "datahub", version: pkg.version });
    for (const { name, route, config, permissions, schema } of list) {
      if (!permissions.every((p) => permits(token, p))) continue;
      server.registerTool(
        name,
        {
          title: route.summary,
          description: route.description ?? route.summary,
          inputSchema: schema,
          annotations: { ...config, openWorldHint: false },
        },
        // Back to the wire form: codecs re-encode, one-way transforms throw.
        (args, ctx) => call(app, route, z.encode(schema, args), ctx.http?.req?.headers),
      );
    }
    return server;
  });
  // A plain 401 up front; the forwarded token still decides each call. The tool list only drops
  // tools whose permission the token lacks.
  app.all("/mcp", auth(storage), async (c: Context<AuthEnv>) => {
    const { name, permissions } = c.var.token;
    const res = await handler.fetch(c.req.raw, {
      authInfo: { token: "", clientId: name, scopes: permissions },
    });
    return c.newResponse(res.body, res);
  });
}
