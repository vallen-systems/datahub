import type { Context, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { hasDatabase, hashToken, permits, type Permission, type Token } from "#auth.ts";
import type { RequestedDatabaseName } from "#http/name.schema.ts";
import type { StoragePort } from "#storage/index.ts";
import type { DatabaseName } from "#types.ts";
import { addLogFields } from "./logger.ts";

export type AuthPort = StoragePort<"resolveToken">;

export type AuthEnv = { Variables: { token: Token } };

/** `Basic` carries the secret as the password, any user. */
type AuthScheme = "Bearer" | "Token" | "Basic";

export type AuthOptions = {
  /** `Authorization` schemes that carry the secret; `Bearer` alone by default. */
  schemes?: AuthScheme[];
  /** Raw secret accepted from this header as a fallback to `Authorization`. */
  legacyHeader?: string;
};

export const LEGACY_UPLOAD_HEADER = "UPLOAD-API-KEY";

// RFC 6750 §3.1: the challenge's "scope" is our permission, named only when one is missing.
function insufficientScope(c: Pick<Context, "header">, message: string, permission?: Permission) {
  const scope = permission ? `, scope="${permission}"` : "";
  c.header("WWW-Authenticate", `Bearer error="insufficient_scope"${scope}`);
  return new HTTPException(403, { message });
}

/** `Authorization` wins; the legacy header (raw secret, no prefix) is the fallback. */
function extractSecret(
  c: Context,
  { schemes = ["Bearer"], legacyHeader }: AuthOptions = {},
): string | undefined {
  const [name = "", credentials = ""] = (c.req.header("Authorization") ?? "").trim().split(/\s+/);
  // RFC 7235 declares the auth-scheme token case-insensitive, so `bearer <secret>` must work too.
  const scheme = schemes.find((s) => s.toLowerCase() === name.toLowerCase());
  if (scheme === "Basic") {
    const userPass = Buffer.from(credentials, "base64").toString();
    const colon = userPass.indexOf(":");
    return colon < 0 ? undefined : userPass.slice(colon + 1);
  }
  if (scheme) return credentials;
  return legacyHeader ? c.req.header(legacyHeader) : undefined;
}

async function resolve(c: Context, storage: AuthPort, options?: AuthOptions): Promise<Token> {
  const secret = extractSecret(c, options);
  if (!secret) {
    // RFC 6750 §3.1: nothing was presented, so the challenge names no error.
    c.header("WWW-Authenticate", "Bearer");
    throw new HTTPException(401, { message: "Missing token" });
  }
  const token = await storage.resolveToken(hashToken(secret));
  if (!token) {
    // RFC 6750 §3.1: one code for expired, revoked and unknown alike
    c.header("WWW-Authenticate", 'Bearer error="invalid_token"');
    throw new HTTPException(401, { message: "Invalid token" });
  }
  return token;
}

/**
 * The API contract, declared per route: a mount states the permission it needs, or authenticates
 * only (whoami). Declared here, the check runs on every request whatever wrote the row, which no
 * creation-time rule can promise. Which database a request may act on is the handler's
 * `requireDatabase`.
 */
export function auth(
  storage: AuthPort,
  permission?: Permission,
  options?: AuthOptions,
): MiddlewareHandler<AuthEnv> {
  // RFC 9111 §3.5 shields only `Authorization`; a token sent in `legacyHeader` looks anonymous to a
  // shared cache. `private` is header-agnostic and closes that; `no-cache` still allows the
  // revalidation an ETag would enable, and Vary keys a private cache per credential.
  const vary = options?.legacyHeader ? `Authorization, ${options.legacyHeader}` : "Authorization";

  return createMiddleware<AuthEnv>(async (c, next) => {
    // Before resolve(), so 401s and 403s carry it. Cache-Control is set, not appended: a route that
    // wants to be cacheable replaces it in its handler.
    c.header("Cache-Control", "private, no-cache");
    c.header("Vary", vary, { append: true });
    const token = await resolve(c, storage, options);
    // Before the check below, so denied attempts are attributed too. Never the secret.
    addLogFields(c, { tokenName: token.name });
    if (permission && !permits(token, permission)) {
      throw insufficientScope(c, `Token lacks "${permission}" permission`, permission);
    }
    c.set("token", token);
    await next();
  });
}

/**
 * The database a handler acts on: `requested` if it is one of the token's databases; none requested,
 * the token's only database. Else 403. Only this turns a `RequestedDatabaseName` into a `DatabaseName`.
 * Checks the token alone, never that the database exists (a 404 comes later from storage).
 * `auth()` checked what, this checks where: call it only under a mount that enforces a permission;
 * under `requireAnyToken` it would fail open.
 */
export function requireDatabase(
  // Not `Context<AuthEnv>`: `Context<E>` is invariant in `E`, and handlers carry more than `AuthEnv`.
  c: Pick<Context<AuthEnv>, "var" | "header">,
  requested?: RequestedDatabaseName,
): DatabaseName {
  const { token } = c.var;
  const only = token.databases !== "*" && token.databases.length === 1 ? token.databases[0]! : null;
  const database = (requested as DatabaseName | undefined) ?? only;
  if (database === null) {
    throw new HTTPException(403, { message: "Token must name exactly one database" });
  }
  if (!hasDatabase(token, database)) {
    throw insufficientScope(c, `Token lacks database "${database}"`);
  }
  return database;
}
