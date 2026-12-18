import { expect } from "vitest";
import {
  createProvisionedToken,
  generateToken,
  hashToken,
  PROVISIONED_TOKEN_NAME,
  type Token,
  type TokenName,
} from "#auth.ts";
import {
  DuplicateTokenError,
  DuplicateTokenSecretError,
  UnknownTokenError,
  UnknownDatabaseError,
} from "#errors.ts";
import type { DatabaseName, DatabaseSelection } from "#types.ts";
import type { Sql } from "./client.ts";
import { fetchAllPages, test } from "./test-utils/index.ts";
import { createToken, deleteToken, listTokens, resolveToken, upsertToken } from "./tokens.ts";

const name = (s: string) => s as TokenName;

/** `limit: 2`, so a few tokens span pages. */
const allTokens = (sql: Sql) => fetchAllPages((cursor) => listTokens(sql, { limit: 2, cursor }));

test("createdBy round-trips, absent when unset", async ({ sql, database }) => {
  const minted = generateToken({
    databases: [database],
    name: name("minted"),
    permissions: ["database:write"],
    createdBy: name("creator"),
  });
  const plain = generateToken({
    databases: [database],
    name: name("plain"),
    permissions: ["database:write"],
  });
  await createToken(sql, minted);
  await createToken(sql, plain);
  const keys = await allTokens(sql);
  expect(keys.find((k) => k.name === minted.token.name)!.createdBy).toBe("creator");
  expect(keys.find((k) => k.name === plain.token.name)!.createdBy).toBeUndefined();
});

test("tokens list in byte order", async ({ sql, database }) => {
  for (const n of ["a_b", "B", "a-b"]) {
    await createToken(
      sql,
      generateToken({ databases: [database], name: name(n), permissions: ["database:read"] }),
    );
  }
  expect((await allTokens(sql)).map((k) => k.name)).toEqual(["B", "a-b", "a_b"]);
});

test("the returned createdAt is the stored one", async ({ sql, database }) => {
  const created = await createToken(
    sql,
    generateToken({ databases: [database], name: name("stamped"), permissions: ["database:read"] }),
  );
  const [listed] = await allTokens(sql);
  expect(created.createdAt).toEqual(listed!.createdAt);
});

test("a second token of the same name is rejected", async ({ sql, database }) => {
  const first = generateToken({
    databases: [database],
    name: name("twice"),
    permissions: ["database:write"],
  });
  const second = generateToken({
    databases: "*",
    name: name("twice"),
    permissions: ["database:read"],
  });
  await createToken(sql, first);
  await expect(createToken(sql, second)).rejects.toThrow(DuplicateTokenError);
});

test("deleted key absent from list", async ({ sql, database }) => {
  const created = generateToken({
    databases: [database],
    name: name("to-delete"),
    permissions: ["database:write"],
  });
  await createToken(sql, created);
  await deleteToken(sql, created.token.name);
  expect(await allTokens(sql)).toEqual([]);
  await expect(deleteToken(sql, created.token.name)).rejects.toThrow(UnknownTokenError);
});

test("token for an unknown database is rejected", async ({ sql, database }) => {
  const created = generateToken({
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- false positive: tsc needs it
    databases: [database, "nowhere" as DatabaseName],
    name: name("orphan"),
    permissions: ["database:write"],
  });
  await expect(createToken(sql, created)).rejects.toThrow(new UnknownDatabaseError("nowhere"));
});

test("valid token resolves with database and permissions", async ({ sql, database }) => {
  const created = generateToken({
    databases: [database],
    name: name("test-key"),
    permissions: ["database:reset", "database:write"],
  });
  await createToken(sql, created);
  const resolved = await resolveToken(sql, created.hash);
  expect(resolved).not.toBeNull();
  expect(resolved!.databases).toEqual([database]);
  expect(resolved!.permissions).toEqual(["database:write", "database:reset"]);
  expect(resolved!.prefix).toBe(created.token.prefix);
  // The round trip through Postgres is what could put the hash or the row id on the record.
  expect(resolved).not.toHaveProperty("hash");
  expect(resolved).not.toHaveProperty("id");
});

test("unknown key resolves to null", async ({ sql }) => {
  const resolved = await resolveToken(sql, new Uint8Array(32));
  expect(resolved).toBeNull();
});

test("expired key does not resolve", async ({ sql, database }) => {
  const created = generateToken({
    databases: [database],
    name: name("expired-key"),
    permissions: ["database:write"],
  });
  created.token.expiresAt = Temporal.Instant.from("2020-01-01T00:00:00Z");
  await createToken(sql, created);
  const resolved = await resolveToken(sql, created.hash);
  expect(resolved).toBeNull();
});

// The touch is throttled so a busy key is not a write hotspot. What must not break is the
// resolve itself: the row still comes back on the request that skips the write.
test("resolve stamps last_used_at once per throttle window", async ({ sql, database }) => {
  const created = generateToken({
    databases: [database],
    name: name("throttled"),
    permissions: ["database:write"],
  });
  await createToken(sql, created);

  const lastUsedOf = async () => (await allTokens(sql))[0]!.lastUsedAt;

  await resolveToken(sql, created.hash);
  const first = await lastUsedOf();
  expect(first).toBeDefined();
  expect(Math.abs(first!.until(Temporal.Now.instant()).total("seconds"))).toBeLessThan(5);

  const resolved = await resolveToken(sql, created.hash);
  expect(resolved!.name).toBe(created.token.name);
  expect(await lastUsedOf()).toEqual(first);
  // Reported as of the previous use, so the second resolve still sees the first one's stamp.
  expect(resolved!.lastUsedAt).toEqual(first);
});

test.for<[string, DatabaseSelection]>([
  ["all", "*"],
  ["none", []],
])("%s databases round-trip", async ([tokenName, databases], { sql }) => {
  const created = generateToken({
    databases,
    name: name(tokenName),
    permissions: ["database:read"],
  });
  await createToken(sql, created);
  expect((await resolveToken(sql, created.hash))!.databases).toEqual(databases);
});

// A stored row is a claim, not a grant. Even a row where nothing survives — written under a newer
// vocabulary, read by a server that predates it — still authenticates, granting nothing.
test("unknown grants drop", async ({ sql }) => {
  const mixed = hashToken("mixed-permissions-key");
  const unknown = hashToken("all-unknown-permissions-key");
  await sql`
    INSERT INTO tokens (name, hash, permissions, prefix, all_databases)
    VALUES ('mixed', ${mixed}, ${["database:read", "bogus"]}, 'dh_mixd0', false)
  `;
  await sql`
    INSERT INTO tokens (name, hash, permissions, prefix, all_databases)
    VALUES ('unknown', ${unknown}, ${["bogus"]}, 'dh_unkn0', false)
  `;

  expect((await resolveToken(sql, mixed))!.permissions).toEqual(["database:read"]);
  const nothingSurvives = await resolveToken(sql, unknown);
  expect(nothingSurvives).not.toBeNull();
  expect(nothingSurvives!.permissions).toEqual([]);
});

/** The seed as it must come back from storage — a literal with no unit tests of its own. */
function expectProvisioned(key: Token | null) {
  expect(key).toMatchObject({
    name: PROVISIONED_TOKEN_NAME,
    permissions: ["admin"],
    databases: "*",
    prefix: "",
  });
  expect(key!.expiresAt).toBeUndefined();
}

// The INSERT branch: every seeded column reaches the table, against the real schema.
test("a fresh seed is written with the full provisioned shape", async ({ sql }) => {
  await upsertToken(sql, createProvisionedToken("fresh-seed"));
  expectProvisioned(await resolveToken(sql, hashToken("fresh-seed")));
});

// Rotation is the whole recovery story — new value, restart. The old value must die without
// taking the row's history with it, which a reinsert on every boot would reset.
test("a new value rotates the key and keeps its history", async ({ sql }) => {
  const provisioned = async () => (await allTokens(sql))[0]!;
  await upsertToken(sql, createProvisionedToken("rotate-old"));
  await resolveToken(sql, hashToken("rotate-old")); // stamps last_used_at
  const before = await provisioned();
  expect(before.lastUsedAt).toBeDefined();

  await upsertToken(sql, createProvisionedToken("rotate-new"));

  const after = await provisioned();
  expect(after.createdAt).toEqual(before.createdAt);
  expect(after.lastUsedAt).toEqual(before.lastUsedAt);
  expect(await resolveToken(sql, hashToken("rotate-old"))).toBeNull();
  expect((await resolveToken(sql, hashToken("rotate-new")))!.name).toBe(PROVISIONED_TOKEN_NAME);
});

// The SET branch, and the reconcile-everything rule against a trimmed SET list: a row wrong in
// every column is put back, including an expiry that would otherwise lock the key out for good.
test("a drifted row is fully reconciled", async ({ sql }) => {
  await sql`
    INSERT INTO tokens (name, hash, permissions, prefix, all_databases, expires_at)
    VALUES (${PROVISIONED_TOKEN_NAME},
            ${hashToken("drifted")}, ${["database:reset"]}, 'dh_drift', false, now() - interval '1 hour')
  `;

  await upsertToken(sql, createProvisionedToken("reconciled"));
  expectProvisioned(await resolveToken(sql, hashToken("reconciled")));
});

test("upsert replaces the named databases", async ({ sql, database }) => {
  const upsert = (databases: DatabaseName[]) =>
    upsertToken(
      sql,
      generateToken({ databases, name: name("named"), permissions: ["database:read"] }),
    );
  await upsert([database]);
  await upsert([]);
  expect(await allTokens(sql)).toMatchObject([{ name: "named", databases: [] }]);
  await expect(upsert(["missing" as DatabaseName])).rejects.toThrow(UnknownDatabaseError);
});

// A value that happens to equal a live key's is a collision, not an adoption — on either branch.
// The SET one is what actually happens: the operator points DATAHUB_TOKEN at a live key's value
// on an already-provisioned instance and restarts.
test("a value colliding with another key's is rejected", async ({ sql, database }) => {
  const other = generateToken({
    databases: [database],
    name: name("collides"),
    permissions: ["database:write"],
  });
  await createToken(sql, other);
  const collide = () => upsertToken(sql, createProvisionedToken(other.secret));

  await expect(collide()).rejects.toThrow(DuplicateTokenSecretError); // INSERT
  await upsertToken(sql, createProvisionedToken("provisioned-value"));
  await expect(collide()).rejects.toThrow(DuplicateTokenSecretError); // SET

  // `name` as the conflict target is what makes these failures: arbitrated on `hash` they would
  // have rewritten the other key's row in place. Neither key moved.
  expect(await resolveToken(sql, other.hash)).toMatchObject({ name: "collides" });
  expect((await resolveToken(sql, hashToken("provisioned-value")))!.name).toBe(
    PROVISIONED_TOKEN_NAME,
  );
});
