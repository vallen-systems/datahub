import type { OpenAPIHono } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import type { Env } from "hono";
import pkg from "../../../package.json" with { type: "json" };
import { registerSecuritySchemes } from "./security.ts";
import { readDescription, TAGS, type OpenAPIConfig } from "./tags.ts";

const OPENAPI_PATH = "/openapi.json";

/** The static half of the document: `paths` and `components` come from the registry. */
const OPENAPI_CONFIG = {
  openapi: "3.1.0",
  info: {
    title: "Vallen DataHub API",
    version: pkg.version,
    license: {
      name: "AGPL-3.0-only",
      url: "https://www.gnu.org/licenses/agpl-3.0.html",
    },
    contact: {
      name: "Vallen Systeme GmbH",
      url: "https://www.vallen.de",
    },
    description: readDescription("info"),
  },
  externalDocs: {
    description: "Source code",
    url: "https://github.com/vallen-systems/datahub",
  },
  tags: [...TAGS],
} satisfies OpenAPIConfig;

/**
 * Serves the document at `/openapi.json` and its Scalar UI at `/docs`. Call last: the document is
 * built here, once, from the routes registered so far.
 *
 * Built once and not per request like `doc31`, which regenerates the whole document from the
 * registry on every call — two orders of magnitude more CPU than a normal answer, on an endpoint
 * no credential guards. Nothing in it depends on the request.
 */
export function registerApiDocs<E extends Env>(app: OpenAPIHono<E>) {
  registerSecuritySchemes(app.openAPIRegistry);
  const document = app.getOpenAPI31Document(OPENAPI_CONFIG);
  app.get(OPENAPI_PATH, (c) => c.json(document));
  app.get(
    "/docs",
    Scalar({
      url: `.${OPENAPI_PATH}`,
      pageTitle: OPENAPI_CONFIG.info.title,
      defaultOpenAllTags: true,
      orderSchemaPropertiesBy: "preserve",
      orderRequiredPropertiesFirst: false,
    }),
  );
}
