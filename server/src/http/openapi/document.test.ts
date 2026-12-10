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

test("descriptions link within the document, never to the project's other docs", async () => {
  const res = await createApp({} as Storage, SILENT_LOGGER).request("/openapi.json");
  const doc = (await res.json()) as { info: { description: string } };
  const text = JSON.stringify(doc);
  const sections = new Set(
    [...doc.info.description.matchAll(/^## (.+)$/gm)].map(([, h = ""]) =>
      h.toLowerCase().replaceAll(" ", "-"),
    ),
  );
  const hrefs = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(([, href = ""]) => href);

  expect(hrefs.filter((h) => h.includes("github.com/vallen-systems"))).toEqual([]);
  expect(hrefs.filter((h) => h.startsWith("#description/") && !sections.has(h.slice(13)))).toEqual(
    [],
  );
});
