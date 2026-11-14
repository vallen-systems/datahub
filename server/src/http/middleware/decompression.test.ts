import { describe, expect, test } from "vitest";
import { createBaseApp } from "#http/factory.ts";
import { compress, SILENT_LOGGER } from "#http/test-utils/index.ts";

const app = createBaseApp(SILENT_LOGGER).post("/", async (c) => c.text(await c.req.text()));

const post = (encoding: string, body: BodyInit) =>
  app.request("/", { method: "POST", headers: { "Content-Encoding": encoding }, body });

describe("bodyDecompression", () => {
  test.each([
    ["gzip", "gzip"],
    ["deflate", "deflate"],
    ["GZIP", "gzip"],
  ] as const)("%s reaches the handler decompressed", async (encoding, format) => {
    const res = await post(encoding, await compress("hello", format));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello");
  });

  test("a plain body labelled gzip is a 400 problem", async () => {
    const res = await post("gzip", new TextEncoder().encode("hello"));
    expect(res.status).toBe(400);
    expect(res.headers.get("Content-Type")).toBe("application/problem+json");
    expect((await res.json()).detail).toBe("Body is not valid gzip");
  });

  test("br is a 415", async () => {
    const res = await post("br", new TextEncoder().encode("hello"));
    expect(res.status).toBe(415);
  });
});
