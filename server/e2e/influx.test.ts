import { expect } from "vitest";
import { test } from "./test-utils.ts";

test("line protocol shows up in a read, a Grafana query and the vJSON setup; a type conflict is 400", async ({
  app,
  admin,
  upload,
  database,
}) => {
  const minted = await admin.post("/v1/tokens", {
    name: "telegraf",
    databases: [database],
    permissions: ["database:write"],
  });
  const { secret } = await minted.json();
  const write = (body: string) =>
    app.request(`/influx/api/v2/write?bucket=${database}`, {
      method: "POST",
      headers: { Authorization: `Token ${secret}` },
      body,
    });

  const written = await write(
    "cpu,host=a usage=10,ok=true 1577880000000000000\n" +
      "cpu,host=a usage=30 1577880001000000000\n" +
      "cpu,host=a ok=false 1577880001500000000",
  );
  expect(written.status).toBe(204);

  const data = await admin.get(
    `/v1/databases/${database}/tables/cpu/data?from=2020-01-01T12:00:00Z&to=2020-01-01T12:00:02Z`,
  );
  expect(await data.json()).toEqual([
    { time: "2020-01-01T12:00:00.000000Z", host: "a", usage: 10, ok: true },
    { time: "2020-01-01T12:00:01.000000Z", host: "a", usage: 30, ok: null },
    { time: "2020-01-01T12:00:01.500000Z", host: "a", usage: null, ok: false },
  ]);

  const res = await admin.post("/v1/grafana/query", {
    spec: {
      version: 1,
      database,
      table: "cpu",
      dimensions: [{ kind: "time" }],
      aggregations: [{ column: "usage", fn: "avg" }],
      filters: { tags: { host: "a" } },
    },
    range: { from: "2020-01-01T12:00:00Z", to: "2020-01-01T12:00:02Z" },
    intervalMs: 60_000,
  });
  expect(res.status).toBe(200);
  const [frame] = await res.json();
  expect(frame.data).toEqual({ values: [[1_577_880_000_000], [20]] });

  // Ad hoc columns, listed as `<table>.<name>`.
  const setup = await (await upload.get("/upload/vjson/v1/setup")).json();
  expect(setup.virtual_channels.cpu.attributes).toEqual([
    "AbsDateTime",
    "cpu.host",
    "cpu.usage",
    "cpu.ok",
  ]);

  const conflict = await write("cpu,host=a usage=1i 1577880002000000000");
  expect(conflict.status).toBe(400);
  expect((await conflict.json()).code).toBe("invalid");
});
