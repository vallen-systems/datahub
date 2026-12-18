import { expect } from "vitest";
import { generateToken, type TokenName } from "#auth.ts";
import type { SqlClient } from "./client.ts";
import { test } from "./test-utils/index.ts";
import { createToken, deleteToken, listTokens } from "./tokens.ts";

// Through `listTokens`: each property holds for every list, so it is tested once.

async function createTokens(sql: SqlClient, names: string[]) {
  for (const name of names) {
    await createToken(
      sql,
      generateToken({ databases: "*", name: name as TokenName, permissions: ["database:read"] }),
    );
  }
}

const names = ({ items }: { items: { name: string }[] }) => items.map((token) => token.name);

test("a page holding exactly the remaining rows is the last", async ({ sql }) => {
  await createTokens(sql, ["a", "b"]);
  const page = await listTokens(sql, { limit: 2 });
  expect(names(page)).toEqual(["a", "b"]);
  expect(page).not.toHaveProperty("nextCursor");
});

test("deleting the cursor row skips nothing", async ({ sql }) => {
  await createTokens(sql, ["a", "b", "c"]);
  const first = await listTokens(sql, { limit: 1 });
  expect(names(first)).toEqual(["a"]);
  await deleteToken(sql, "a" as TokenName);
  const next = await listTokens(sql, { limit: 2, cursor: first.nextCursor });
  expect(names(next)).toEqual(["b", "c"]);
});
