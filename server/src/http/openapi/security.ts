import type { OpenAPIHono } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import type { Permission } from "#auth.ts";
import { auth, type AuthEnv, type AuthOptions, type AuthPort } from "#http/middleware/auth.ts";
import { dedent } from "#utils.ts";
import { problemContent, type ProblemResponse } from "./content.ts";

// The scheme name of the document, declared beside the requirements that reference it.
const SECURITY_SCHEME = "Bearer";

/**
 * The scheme the operations reference, on the document's registry. Its description is the one
 * place the token how-to is written; the operations only name the permission they need.
 */
export function registerSecuritySchemes(registry: OpenAPIHono["openAPIRegistry"]) {
  registry.registerComponent("securitySchemes", SECURITY_SCHEME, {
    type: "http",
    scheme: "bearer",
    bearerFormat: "Token",
    description: dedent`
      Send the secret of your token as \`Authorization: Bearer <secret>\`.

      The \`/influx/\` endpoints also accept \`Token <secret>\`, and \`Basic\` with the secret as the password and any user name.
    `,
  });
}

/** The 401 every authenticated operation can answer before its handler runs. */
const CREDENTIAL_PROBLEM = problemContent(401, "The token is missing or not valid.", {
  "missing-token": { detail: "Missing token" },
  "invalid-token": { detail: "Invalid token" },
});

function forbiddenDescription(permission: Permission): string {
  const lacks = `The token does not have \`${permission}\` permission`;
  // `admin` is always on "*", so it cannot lack a database.
  return permission === "admin" ? `${lacks}.` : `${lacks} or access to the database.`;
}

/** The 403 a guarded operation can answer, from the middleware or the handler's database check. */
function permissionProblems(permission: Permission) {
  return {
    401: CREDENTIAL_PROBLEM,
    403: problemContent(403, forbiddenDescription(permission), {
      "missing-permission": { detail: `Token lacks "${permission}" permission` },
    }),
  };
}

/**
 * The auth contract of a documented operation, derived from one permission so enforcement and
 * documentation cannot disagree: `createOperation` folds the whole contract into the route config.
 */
export type Secured<Status extends 401 | 403 = 401 | 403> = {
  middleware: MiddlewareHandler<AuthEnv>;
  // Scheme name to the roles it must grant. OpenAPI 3.1 sanctions a non-empty role list for
  // non-OAuth schemes: https://spec.openapis.org/oas/v3.1.0#security-requirement-object.
  security: Record<string, string[]>[];
  problems: Record<Status, ProblemResponse>;
};

/** Any valid token: the operation authenticates its caller without demanding a grant. */
export function requireAnyToken(storage: AuthPort): Secured<401> {
  return {
    middleware: auth(storage),
    // Empty role list: the scheme is required, no permission is.
    security: [{ [SECURITY_SCHEME]: [] }],
    problems: { 401: CREDENTIAL_PROBLEM },
  };
}

export function requireToken(
  storage: AuthPort,
  permission: Permission,
  options?: AuthOptions,
): Secured {
  return {
    middleware: auth(storage, permission, options),
    security: [{ [SECURITY_SCHEME]: [permission] }],
    problems: permissionProblems(permission),
  };
}
