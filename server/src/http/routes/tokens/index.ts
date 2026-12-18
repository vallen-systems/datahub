import { z } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import { generateToken, PROVISIONED_TOKEN_NAME } from "#auth.ts";
import {
  DuplicateTokenError,
  InvalidCursorError,
  InvalidTokenError,
  UnknownDatabaseError,
  UnknownTokenError,
} from "#errors.ts";
import { asHttpError } from "#http/error.ts";
import { createOperation, createRouter, MCP_TOOL } from "#http/factory.ts";
import type { AuthPort } from "#http/middleware/auth.ts";
import { addLogFields } from "#http/middleware/logger.ts";
import { jsonContent, jsonContentRequired, problemContent } from "#http/openapi/content.ts";
import { requireAnyToken, requireToken } from "#http/openapi/security.ts";
import { ListOptionsSchema } from "#http/page.schema.ts";
import type { StoragePort } from "#storage/index.ts";
import {
  CreateTokenRequestSchema,
  CreateTokenResponseSchema,
  ListTokensResponseSchema,
  TokenParamsSchema,
  TokenSchema,
} from "./index.schema.ts";

const PROVISIONED_DETAIL = `Token "${PROVISIONED_TOKEN_NAME}" is provisioned from DATAHUB_TOKEN, can't be deleted`;

export type TokensPort = AuthPort & StoragePort<"listTokens" | "createToken" | "deleteToken">;

export function createTokensRoute(storage: TokensPort) {
  const router = createRouter();
  const anyToken = requireAnyToken(storage);
  const manageTokens = requireToken(storage, "admin");

  router.openapi(
    createOperation(manageTokens, {
      method: "post",
      path: "/",
      operationId: "createToken",
      tags: ["tokens"],
      summary: "Create a token",
      request: {
        body: jsonContentRequired(CreateTokenRequestSchema, "The token to create."),
      },
      responses: {
        201: {
          ...jsonContent(CreateTokenResponseSchema, "The created token."),
          headers: z.object({
            "Cache-Control": z.string().describe("`no-store`, because the body contains a secret."),
          }),
        },
        // Replaces the derived 400, so its description covers the schema violations too.
        400: problemContent(400, "The body is not valid, or it breaks a token rule.", {
          "admin-not-alone": { detail: '"admin" must stand alone: it implies every permission' },
          "admin-not-all": { detail: '"admin" must be on all databases ("*")' },
          "reset-on-all": { detail: '"database:reset" must name its databases, not "*"' },
          "expired-in-past": { detail: '"expiresAt" must be in the future' },
        }),
        409: problemContent(409, "A token with that name already exists.", {
          "duplicate-name": { detail: "Duplicate token: uploader" },
        }),
        422: problemContent(422, "A database in `databases` does not exist.", {
          "unknown-database": { detail: "Unknown database: plant-a" },
        }),
      },
    }),
    async (c) => {
      try {
        const { token, hash, secret } = generateToken({
          ...c.req.valid("json"),
          createdBy: c.var.token.name,
        });
        const created = await storage.createToken({ token, hash });
        // Carries the one-time secret, so no cache may store it (RFC 6749 §5.1).
        c.header("Cache-Control", "no-store");
        addLogFields(c, { issuedTokenName: token.name });
        return c.json(z.encode(CreateTokenResponseSchema, { ...created, secret }), 201);
      } catch (err) {
        throw asHttpError(err, {
          400: [InvalidTokenError],
          409: [DuplicateTokenError],
          422: [UnknownDatabaseError],
        });
      }
    },
  );

  router.openapi(
    createOperation(manageTokens, {
      method: "get",
      path: "/",
      operationId: "listTokens",
      tags: ["tokens"],
      summary: "List the tokens",
      request: { query: ListOptionsSchema },
      responses: {
        200: jsonContent(ListTokensResponseSchema, "A page of tokens."),
        // Replaces the derived 400, so its description covers the schema violations too.
        400: problemContent(400, "The query is not valid, or `cursor` is not a valid cursor.", {
          "invalid-cursor": { detail: new InvalidCursorError("abc").message },
        }),
      },
      [MCP_TOOL]: { readOnlyHint: true },
    }),
    async (c) => {
      try {
        const page = await storage.listTokens(c.req.valid("query"));
        return c.json(z.encode(ListTokensResponseSchema, page), 200);
      } catch (err) {
        throw asHttpError(err, { 400: [InvalidCursorError] });
      }
    },
  );

  router.openapi(
    createOperation(anyToken, {
      method: "get",
      path: "/self",
      operationId: "getCurrentToken",
      tags: ["tokens"],
      summary: "Read the current token",
      description: "Returns the token of the request. Requires no permission.",
      responses: {
        200: jsonContent(TokenSchema, "The token of the request."),
      },
      [MCP_TOOL]: { readOnlyHint: true },
    }),
    (c) => c.json(z.encode(TokenSchema, c.var.token), 200),
  );

  router.openapi(
    createOperation(manageTokens, {
      method: "delete",
      // OpenAPI syntax; the library converts it to Hono's `:name`. A literal `:name` would land in
      // the document as the path.
      path: "/{name}",
      operationId: "deleteToken",
      tags: ["tokens"],
      summary: "Delete a token",
      description: "The next request with that token fails with `401`.",
      request: { params: TokenParamsSchema },
      responses: {
        204: { description: "The token was deleted." },
        404: problemContent(404, "The token does not exist.", {
          "unknown-name": { detail: "Unknown token: uploader" },
        }),
        409: problemContent(409, "You cannot delete `_admin`, the token from `DATAHUB_TOKEN`.", {
          provisioned: { detail: PROVISIONED_DETAIL },
        }),
      },
      [MCP_TOOL]: { destructiveHint: true, idempotentHint: true },
    }),
    async (c) => {
      const { name } = c.req.valid("param");
      // Deleted, it would be recreated on the next boot.
      if (name === PROVISIONED_TOKEN_NAME) {
        throw new HTTPException(409, { message: PROVISIONED_DETAIL });
      }
      try {
        await storage.deleteToken(name);
      } catch (err) {
        throw asHttpError(err, { 404: [UnknownTokenError] });
      }
      return c.body(null, 204);
    },
  );

  return router;
}
