import { expect } from "vitest";
import { PROVISIONED_TOKEN_NAME } from "#auth.ts";
import { ABS_DATE_TIME_ID, VJSON_ABS_DATE_TIME } from "#http/routes/vjson/constants.ts";
import { createClient, test } from "./test-utils.ts";

const VJSON = "/upload/vjson/v1";

// Creates and drops its own database, so it takes neither `database` nor `upload`.
test("mint a token, revoke it, drop the database", async ({ app, admin }) => {
  const current = await admin.get("/v1/tokens/self");
  expect(current.status).toBe(200);
  expect(await current.json()).toMatchObject({ name: PROVISIONED_TOKEN_NAME, databases: "*" });

  const created = await admin.post("/v1/databases", { name: "e2e" });
  expect(created.status).toBe(201);
  expect(await created.json()).toMatchObject({ name: "e2e" });
  // The name is the id, so a second one is a conflict rather than a second row.
  expect((await admin.post("/v1/databases", { name: "e2e" })).status).toBe(409);

  const body = { name: "uploader", databases: ["e2e"], permissions: ["database:write"] };
  const minted = await admin.post("/v1/tokens", body);
  expect(minted.status).toBe(201);
  const token = await minted.json();
  expect(token.secret).toEqual(expect.any(String));
  expect((await admin.post("/v1/tokens", body)).status).toBe(409);

  // The assertion no mock can make: the returned secret hashes to the row `resolveToken` finds.
  const uploader = createClient(app, token.secret);
  const whoami = await uploader.get("/v1/tokens/self");
  expect(whoami.status).toBe(200);
  expect(await whoami.json()).toMatchObject({ name: "uploader", databases: ["e2e"] });

  expect((await admin.delete("/v1/tokens/uploader")).status).toBe(204);
  expect((await uploader.get("/v1/tokens/self")).status).toBe(401);

  expect((await admin.delete("/v1/databases/e2e")).status).toBe(204);
  expect(await (await admin.get("/v1/databases")).json()).toEqual({ items: [] });
});

test("a token sees only its database", async ({ app, admin, upload, database }) => {
  const setup = {
    attributes: { [ABS_DATE_TIME_ID]: VJSON_ABS_DATE_TIME, A: { type: "float32" } },
    virtual_channels: { hits: { attributes: [ABS_DATE_TIME_ID, "A"] } },
  };
  expect((await upload.post(`${VJSON}/setup`, setup)).status).toBe(201);

  expect((await admin.post("/v1/databases", { name: "other" })).status).toBe(201);
  const minted = await admin.post("/v1/tokens", {
    name: "other-uploader",
    databases: ["other"],
    permissions: ["database:read", "database:write"],
  });
  expect(minted.status).toBe(201);
  const other = createClient(app, (await minted.json()).secret);

  expect(await (await admin.get("/v1/databases")).json()).toMatchObject({
    items: [{ name: "other" }, { name: database }],
  });
  expect(await (await other.get("/v1/databases")).json()).toMatchObject({
    items: [{ name: "other" }],
  });

  expect(await (await other.get(`${VJSON}/setup`)).json()).toEqual({
    attributes: {},
    virtual_channels: {},
  });

  expect((await admin.delete("/v1/databases/other")).status).toBe(204);
});

test("a token for a database that does not exist is 422", async ({ admin }) => {
  const res = await admin.post("/v1/tokens", {
    name: "orphan",
    databases: ["missing"],
    permissions: ["database:write"],
  });
  expect(res.status).toBe(422);
});
