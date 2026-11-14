import { expect, test } from "vitest";
import { createApp } from "#http/app.ts";
import { SILENT_LOGGER } from "#http/test-utils/index.ts";
import type { Storage } from "#storage/index.ts";

test("the committed openapi.json matches the served document", async () => {
  const res = await createApp({} as Storage, SILENT_LOGGER).request("/openapi.json");
  await expect(JSON.stringify(await res.json(), null, 2) + "\n").toMatchFileSnapshot(
    "../../../openapi.json",
  );
});
