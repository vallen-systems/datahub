import { parsePermissions, type HashedToken, type Token, type TokenName } from "#auth.ts";
import {
  DuplicateTokenError,
  DuplicateTokenSecretError,
  UnknownDatabaseError,
  UnknownTokenError,
} from "#errors.ts";
import type { DatabaseName, ListOptions, Page } from "#types.ts";
import {
  isUniqueViolation,
  single,
  type Sql,
  type SqlClient,
  type TransactionSql,
} from "./client.ts";
import { keyset, toPage } from "./cursor.ts";

type TokenRow = {
  name: TokenName;
  prefix: string;
  permissions: string[];
  created_at: Temporal.Instant;
  expires_at: Temporal.Instant | null;
  last_used_at: Temporal.Instant | null;
  created_by: TokenName | null;
  all_databases: boolean;
  databases: DatabaseName[];
};

function parseRow(row: TokenRow): Token {
  return {
    name: row.name,
    prefix: row.prefix,
    permissions: parsePermissions(row.permissions),
    databases: row.all_databases ? "*" : row.databases,
    createdAt: row.created_at,
    expiresAt: row.expires_at ?? undefined,
    lastUsedAt: row.last_used_at ?? undefined,
    createdBy: row.created_by ?? undefined,
  };
}

/** Columns for `parseRow`, selected `FROM tokens`. */
function columns(sql: Sql) {
  return sql`
    name, prefix, permissions, created_at, expires_at, last_used_at, created_by, all_databases,
    ARRAY(
      SELECT d.name FROM token_databases td JOIN databases d ON d.id = td.database_id
      WHERE td.token_id = tokens.id ORDER BY d.name
    ) AS databases
  `;
}

export async function listTokens(sql: Sql, options: ListOptions): Promise<Page<Token>> {
  const { after, limit } = keyset(sql, sql`name`, options);
  const rows = await sql<TokenRow[]>`
    SELECT ${columns(sql)}
    FROM tokens
    WHERE ${after}
    ORDER BY name
    ${limit}
  `;
  return toPage(rows.map(parseRow), options.limit, (token) => token.name);
}

/**
 * `FOR KEY SHARE` holds the named databases until the INSERT commits, so a racing delete waits and
 * then its cascade removes the link.
 */
async function lockDatabases(tx: TransactionSql, names: DatabaseName[]): Promise<number[]> {
  const rows = await tx<{ id: number; name: DatabaseName }[]>`
    SELECT id, name FROM databases WHERE name = ANY (${names}::text[]) FOR KEY SHARE
  `;
  const found = new Set(rows.map((row) => row.name));
  const missing = names.find((name) => !found.has(name));
  if (missing !== undefined) throw new UnknownDatabaseError(missing);
  return rows.map((row) => row.id);
}

async function linkDatabases(sql: Sql, tokenId: number, databaseIds: number[]): Promise<void> {
  await sql`
    INSERT INTO token_databases (token_id, database_id)
    SELECT ${tokenId}, unnest(${databaseIds}::bigint[])
  `;
}

export async function createToken(sql: SqlClient, { token, hash }: HashedToken): Promise<Token> {
  try {
    return await sql.begin(async (tx) => {
      const ids = token.databases === "*" ? [] : await lockDatabases(tx, token.databases);
      const { id, createdAt } = single(
        await tx<{ id: number; createdAt: Temporal.Instant }[]>`
          INSERT INTO tokens (name, hash, expires_at, permissions, all_databases, prefix, created_by)
          VALUES (${token.name}, ${hash}, ${token.expiresAt ?? null}, ${token.permissions},
                  ${token.databases === "*"}, ${token.prefix}, ${token.createdBy ?? null})
          RETURNING id, created_at AS "createdAt"
        `,
      );
      await linkDatabases(tx, id, ids);
      return { ...token, createdAt };
    });
  } catch (err) {
    // `hash` is 32 random bytes, so a unique violation is the name.
    // The link PK can't trip: the lookup returns each database once.
    if (isUniqueViolation(err)) throw new DuplicateTokenError(token.name);
    throw err;
  }
}

/**
 * Write `hashed` as a whole row, creating or reconciling: the caller holds the desired state, so
 * every column follows it except the history pair `created_at`/`last_used_at`. Total because the
 * INSERT branch needs every NOT NULL column — a partial input could only ever update.
 */
export async function upsertToken(sql: SqlClient, { token, hash }: HashedToken): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      const ids = token.databases === "*" ? [] : await lockDatabases(tx, token.databases);
      const { id } = single(
        await tx<{ id: number }[]>`
          INSERT INTO tokens (name, hash, expires_at, permissions, all_databases, prefix)
          VALUES (${token.name}, ${hash}, ${token.expiresAt ?? null}, ${token.permissions},
                  ${token.databases === "*"}, ${token.prefix})
          ON CONFLICT (name) DO UPDATE
            SET all_databases = EXCLUDED.all_databases, hash = EXCLUDED.hash,
                expires_at = EXCLUDED.expires_at, permissions = EXCLUDED.permissions,
                prefix = EXCLUDED.prefix
          RETURNING id
        `,
      );
      await tx`DELETE FROM token_databases WHERE token_id = ${id}`;
      await linkDatabases(tx, id, ids);
    });
  } catch (err) {
    // `name` conflicts are the arbiter, so `hash` is the only unique index left to trip.
    if (isUniqueViolation(err)) throw new DuplicateTokenSecretError();
    throw err;
  }
}

export async function deleteToken(sql: Sql, name: TokenName): Promise<void> {
  const result = await sql`DELETE FROM tokens WHERE name = ${name}`;
  if (result.count === 0) throw new UnknownTokenError(name);
}

/**
 * Touching `last_used_at` on every resolve would make one row per token a write hotspot — a
 * Grafana wall on a short refresh is enough. It only answers "is this token still in use", so the
 * write is skipped while the stored value is younger than this.
 */
const LAST_USED_RESOLUTION = "5 minutes";

/**
 * The row is always returned; the touch is conditional, in the same round trip.
 * `last_used_at` is therefore the value *before* this call — usage is recorded, not reported.
 */
export async function resolveToken(sql: Sql, tokenHash: Uint8Array): Promise<Token | null> {
  const rows = await sql<TokenRow[]>`
    WITH found AS (
      SELECT id, ${columns(sql)}
      FROM tokens
      WHERE hash = ${tokenHash} AND (expires_at IS NULL OR expires_at > now())
    ), touched AS (
      UPDATE tokens SET last_used_at = now()
      WHERE id IN (SELECT id FROM found)
        AND (last_used_at IS NULL OR last_used_at < now() - ${LAST_USED_RESOLUTION}::interval)
    )
    SELECT * FROM found
  `;
  const [row] = rows;
  return row ? parseRow(row) : null;
}
