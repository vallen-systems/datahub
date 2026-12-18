import { describe, expect, test } from "vitest";
import {
  generateToken,
  hasDatabase,
  hashToken,
  PERMISSIONS,
  permits,
  type Permission,
  type TokenName,
} from "./auth.ts";
import { InvalidTokenError } from "./errors.ts";
import type { DatabaseName, DatabaseSelection } from "./types.ts";

const DATABASE = "plant-a" as DatabaseName;
const OTHER = "plant-b" as DatabaseName;
const name = (s: string) => s as TokenName;

describe("generateToken", () => {
  test("dedupes the grants and databases, ordering grants by vocabulary", () => {
    const { token } = generateToken({
      databases: [OTHER, DATABASE, OTHER],
      name: name("duplicated"),
      permissions: ["database:reset", "database:write", "database:reset"],
    });
    expect(token.permissions).toEqual(["database:write", "database:reset"]);
    expect(token.databases).toEqual([DATABASE, OTHER]);
  });

  test.each<[Permission[], DatabaseSelection, string]>([
    [[], "*", "Permissions must not be empty"],
    [["admin", "database:read"], "*", '"admin" must stand alone: it implies every permission'],
    [["admin"], [DATABASE], '"admin" must be on all databases ("*")'],
    [["database:read", "database:reset"], "*", '"database:reset" must name its databases, not "*"'],
  ])("refuses %j on %j", (permissions, databases, message) => {
    expect(() => generateToken({ databases, name: name("bad"), permissions })).toThrow(
      new InvalidTokenError(message),
    );
  });

  test("refuses a past expiresAt", () => {
    const expiresAt = Temporal.Instant.from("2020-01-01T00:00:00Z");
    expect(() =>
      generateToken({
        databases: "*",
        name: name("bad"),
        permissions: ["database:read"],
        expiresAt,
      }),
    ).toThrow(new InvalidTokenError('"expiresAt" must be in the future'));
  });

  test("generates dh_-prefixed base64url secret with matching prefix and hash", () => {
    const { secret, hash, token } = generateToken({
      databases: "*",
      name: name("test"),
      permissions: ["database:read"],
    });
    expect(secret).toMatch(/^dh_[A-Za-z0-9_-]{43}$/);
    expect(token.prefix).toBe(secret.slice(0, 8));
    expect(hash).toEqual(hashToken(secret));
    expect(token).not.toHaveProperty("hash");
  });
});

describe("permits", () => {
  test.each<[Permission[], Permission, boolean]>([
    [["database:write"], "database:write", true],
    [["database:write"], "database:read", false],
    [["database:write"], "admin", false],
    [[], "database:read", false],
  ])("%j: %s → %s", (permissions, permission, expected) => {
    expect(permits({ permissions }, permission)).toBe(expected);
  });

  test("admin implies every permission", () => {
    const admin = { permissions: ["admin" as const] };
    expect(PERMISSIONS.every((p) => permits(admin, p))).toBe(true);
  });
});

describe("hasDatabase", () => {
  test.each<[DatabaseSelection, DatabaseName, boolean]>([
    [[], DATABASE, false],
    [[DATABASE], DATABASE, true],
    [[DATABASE], OTHER, false],
    [[DATABASE, OTHER], OTHER, true],
    ["*", OTHER, true],
  ])("%j: %s → %s", (databases, database, expected) => {
    expect(hasDatabase({ databases }, database)).toBe(expected);
  });
});
