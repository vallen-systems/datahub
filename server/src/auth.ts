import { createHash, randomBytes } from "node:crypto";
import { InvalidTokenError } from "./errors.ts";
import type { Brand, DatabaseName } from "./types.ts";

export type TokenName = Brand<string, "TokenName">;

export const PERMISSIONS = ["admin", "database:read", "database:write", "database:reset"] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * The one place raw grants become a permission list: values outside the vocabulary are dropped and
 * `PERMISSIONS` order is imposed, so the mint side and the read side agree on what a token holds.
 */
export function parsePermissions(raw: Iterable<string>): Permission[] {
  const granted = new Set(raw);
  return PERMISSIONS.filter((p) => granted.has(p));
}

export type Token = {
  name: TokenName;
  prefix: string; // first 8 chars of the secret, for display/audit
  permissions: Permission[];
  databases: DatabaseName[] | "*"; // `"*"`: every database, present and future
  createdAt: Temporal.Instant;
  expiresAt?: Temporal.Instant;
  lastUsedAt?: Temporal.Instant;
  createdBy?: TokenName; // label only: the creator may since be gone or its name reused
};

/** A token before storage: the database stamps `createdAt`, use stamps `lastUsedAt`. */
export type NewToken = Omit<Token, "createdAt" | "lastUsedAt">;

export type HashedToken = {
  token: NewToken;
  hash: Uint8Array;
};

export type IssuedToken = HashedToken & {
  secret: string;
};

/** `admin`, or holds `permission`. Where it applies is `hasDatabase`. */
export function permits(token: Pick<Token, "permissions">, permission: Permission): boolean {
  return token.permissions.includes("admin") || token.permissions.includes(permission);
}

/** One of the token's databases (`"*"`: every one). */
export function hasDatabase(token: Pick<Token, "databases">, database: DatabaseName): boolean {
  return token.databases === "*" || token.databases.includes(database);
}

export function hashToken(secret: string): Uint8Array {
  return createHash("sha256").update(secret).digest();
}

/** The mint rules, all here so every caller gets them. */
export function generateToken(fields: {
  name: TokenName;
  databases: DatabaseName[] | "*";
  permissions: Permission[];
  expiresAt?: Temporal.Instant;
  createdBy?: TokenName;
}): IssuedToken {
  if (fields.permissions.length === 0) {
    throw new InvalidTokenError("Permissions must not be empty");
  }
  if (fields.permissions.includes("admin")) {
    if (fields.permissions.some((p) => p !== "admin")) {
      throw new InvalidTokenError('"admin" must stand alone: it implies every permission');
    }
    if (fields.databases !== "*") {
      throw new InvalidTokenError('"admin" must be on all databases ("*")');
    }
  }
  if (fields.permissions.includes("database:reset") && fields.databases === "*") {
    throw new InvalidTokenError('"database:reset" must name its databases, not "*"');
  }
  if (fields.expiresAt && Temporal.Instant.compare(fields.expiresAt, Temporal.Now.instant()) <= 0) {
    throw new InvalidTokenError('"expiresAt" must be in the future');
  }
  const secret = "dh_" + randomBytes(32).toString("base64url");
  const token: NewToken = {
    name: fields.name,
    prefix: secret.slice(0, 8),
    permissions: parsePermissions(fields.permissions),
    databases: fields.databases === "*" ? "*" : [...new Set(fields.databases)].sort(),
    expiresAt: fields.expiresAt,
    createdBy: fields.createdBy,
  };
  return { token, hash: hashToken(secret), secret };
}

/**
 * Identity of the config-owned token: fixed so every boot upserts the same row. Under the
 * reserved prefix, so no client can mint a token of that name; the delete route refuses it.
 */
export const PROVISIONED_TOKEN_NAME = "_admin" as TokenName;

/** The seed for the token provisioned from DATAHUB_TOKEN. All databases, never expires. */
export function createProvisionedToken(secret: string): HashedToken {
  return {
    token: {
      name: PROVISIONED_TOKEN_NAME,
      permissions: ["admin"],
      databases: "*",
      prefix: "", // operator-chosen value: any persisted fragment could be meaningful
    },
    hash: hashToken(secret),
  };
}
