import { z } from "@hono/zod-openapi";

/**
 * What any user-chosen name may be (database, token, table, column, tag): URL-safe, so a name is a
 * path segment as is. A leading `_` is the server's, a leading `-` is an argument to somebody's CLI.
 */
export const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Read responses name their time column `time`; in any case, as SQL clients ignore case. */
export function isReservedColumnName(name: string): boolean {
  return name.toLowerCase() === "time";
}

const NameSchema = z
  .string()
  .regex(
    NAME_PATTERN,
    "must be 1 to 64 characters of A-Z, a-z, 0-9, _ and -, starting with a letter or digit; a leading _ is reserved for server-owned names",
  );

export const DatabaseNameSchema = NameSchema.brand<"DatabaseName">().describe(
  "The name of the database.",
);

/**
 * A database name a data route reads from the request; `requireDatabase` turns it into a
 * `DatabaseName`, so a handler that skips the check doesn't compile.
 */
export const RequestedDatabaseNameSchema = NameSchema.brand<"RequestedDatabaseName">().describe(
  "The name of the database.",
);
export type RequestedDatabaseName = z.infer<typeof RequestedDatabaseNameSchema>;

export const OptionalDatabaseNameSchema = RequestedDatabaseNameSchema.optional().describe(
  "The name of the database. Required unless the token has exactly one database.",
);

export const TokenNameSchema = NameSchema.refine((name) => name !== "self", {
  error: '"self" is reserved for the caller\'s own token',
})
  .brand<"TokenName">()
  .describe(
    "The name of the token. Cannot be `self`, because `GET /v1/tokens/self` returns the token of the request.",
  );
