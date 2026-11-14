import { expect } from "vitest";
import { ABS_DATE_TIME_ID, VJSON_ABS_DATE_TIME } from "#http/routes/vjson/constants.ts";
import { test } from "./test-utils.ts";

const VJSON = "/upload/vjson/v1";

// The server's definition, not a copy, so what it synthesizes compares equal to it.
const SETUP = {
  attributes: {
    [ABS_DATE_TIME_ID]: VJSON_ABS_DATE_TIME,
    A: {
      type: "float32",
      unit: "dB",
      descr: "Peak amplitude",
      softLimits: [0, 100],
      format: "%.2f",
    },
  },
  virtual_channels: { hits: { name: "Hits", attributes: [ABS_DATE_TIME_ID, "A"] } },
};

const ROWS = [
  ["hits", "2020-01-01T12:00:00Z", 79.23, 67],
  ["hits", "2020-01-01T12:00:01Z", 73.52, 53],
  ["hits", "2020-01-01T12:00:02Z", 81.1, 91],
];

test("create a setup, extend it, upload rows twice", async ({ upload }) => {
  expect(await (await upload.get(`${VJSON}/setup`)).json()).toEqual({
    attributes: {},
    virtual_channels: {},
  });

  const early = await upload.post(`${VJSON}/commands`, {
    commands: [{ cmdName: "addAttribute", attributeId: "CNTS", type: "uint32" }],
  });
  expect(early.status).toBe(409);

  const created = await upload.post(`${VJSON}/setup`, SETUP);
  expect(created.status).toBe(201);
  expect(await created.json()).toEqual({ attributes: 2, virtualChannels: 1 });
  expect((await upload.post(`${VJSON}/setup`, SETUP)).status).toBe(409);

  // Every field crosses `parseAttribute` -> columns -> `serializeAttribute` and back.
  expect(await (await upload.get(`${VJSON}/setup`)).json()).toEqual(SETUP);

  // Sent back to front: the server sorts `addAttribute` first, so `CNTS` exists before the add.
  const applied = await upload.post(`${VJSON}/commands`, {
    commands: [
      {
        cmdName: "addVirtualChannelAttributes",
        virtualChannelId: "hits",
        attributes: ["CNTS"],
      },
      {
        cmdName: "addAttribute",
        attributeId: "CNTS",
        type: "uint32",
        descr: "Ring down count",
        format: "%d",
      },
    ],
  });
  expect(applied.status).toBe(201);
  expect(await applied.json()).toEqual({
    addAttribute: 1,
    addVirtualChannel: 0,
    addVirtualChannelAttributes: 1,
  });

  // Both commands ran in one real transaction, in the order the server sorted them into.
  const extended = await (await upload.get(`${VJSON}/setup`)).json();
  expect(extended.attributes.CNTS).toEqual({
    type: "uint32",
    descr: "Ring down count",
    format: "%d",
  });
  expect(extended.virtual_channels.hits.attributes).toEqual([ABS_DATE_TIME_ID, "A", "CNTS"]);

  const uploaded = await upload.post(`${VJSON}/data`, { data: ROWS });
  expect(uploaded.status).toBe(201);
  expect(await uploaded.json()).toEqual({ hits: { success: 3 } });

  // Stored rows are skipped.
  const again = await upload.post(`${VJSON}/data`, { data: ROWS });
  expect(again.status).toBe(201);
  expect(await again.json()).toEqual({ hits: { success: 0 } });
});

const COLUMNS = [ABS_DATE_TIME_ID, "A", "min(A)", "deltaT", "deltaT()"];

test("a channel of raw, pre-aggregated and deltaT() columns round-trips", async ({
  admin,
  upload,
  database,
}) => {
  const setup = {
    attributes: {
      [ABS_DATE_TIME_ID]: VJSON_ABS_DATE_TIME,
      A: { type: "float32", unit: "dB" },
      deltaT: { type: "float32", unit: "s", descr: "Arrival time difference" },
    },
    virtual_channels: { stat: { attributes: COLUMNS } },
  };
  expect((await upload.post(`${VJSON}/setup`, setup)).status).toBe(201);

  const read = await (await upload.get(`${VJSON}/setup`)).json();
  expect(read.virtual_channels.stat.attributes).toEqual(COLUMNS);
  // `deltaT()` is a column only; the client's `deltaT` is a global attribute like any other.
  expect(Object.keys(read.attributes)).toEqual([ABS_DATE_TIME_ID, "A", "deltaT"]);

  // Four real series: the client fills the reduction and both deltaT columns itself.
  const uploaded = await upload.post(`${VJSON}/data`, {
    data: [["stat", "2020-01-01T12:00:00Z", 79.23, 71.0, 0.004, 1.0]],
  });
  expect(uploaded.status).toBe(201);
  expect(await uploaded.json()).toEqual({ stat: { success: 1 } });

  const data = await admin.get(
    `/v1/databases/${database}/tables/stat/data?from=2020-01-01T12:00:00Z&to=2020-01-01T12:00:01Z`,
  );
  expect(await data.json()).toEqual([
    {
      time: "2020-01-01T12:00:00.000000Z",
      A: 79.23,
      "min(A)": 71,
      deltaT: 0.004,
      _deltaT: 1,
    },
  ]);
});

// Hits on several channels share a timestamp: as a tag, CHAN keeps them apart.
test("a hit channel stores CHAN as a tag, read back as JSON and CSV", async ({
  admin,
  upload,
  database,
}) => {
  const setup = {
    attributes: {
      [ABS_DATE_TIME_ID]: VJSON_ABS_DATE_TIME,
      // A unit the tag drops, which the schema would refuse.
      CHAN: { type: "uint32", unit: "#", descr: "Channel" },
      A: { type: "float32", unit: "dB" },
      B: { type: "float32" },
    },
    virtual_channels: {
      1: {
        name: "Plate Hits",
        prop: ["STREAM", "HIT"],
        attributes: [ABS_DATE_TIME_ID, "CHAN", "A", "B"],
      },
    },
  };
  expect((await upload.post(`${VJSON}/setup`, setup)).status).toBe(201);
  expect(await (await upload.get(`${VJSON}/setup`)).json()).toEqual(setup);

  const uploaded = await upload.post(`${VJSON}/data`, {
    data: [
      [1, "2020-01-01T12:00:00Z", 1, 79.23, 1.5],
      [1, "2020-01-01T12:00:00Z", 2, 73.52, null],
      [1, "2020-01-01T12:00:00.5Z", null, 2, 0.25],
      [1, "2020-01-01T12:00:01.000037Z", 1, null, 3],
      [1, "2020-01-01T12:00:02Z", 1, 50, 50],
    ],
  });
  expect(uploaded.status).toBe(201);
  expect(await uploaded.json()).toEqual({ 1: { success: 5 } });

  // `to` is exclusive; time has fixed width; a set without CHAN reads it as null.
  const range = "from=2020-01-01T12:00:00Z&to=2020-01-01T12:00:02Z";
  const data = await admin.get(`/v1/databases/${database}/tables/1/data?${range}`);
  expect(await data.json()).toEqual([
    { time: "2020-01-01T12:00:00.000000Z", CHAN: "1", A: 79.23, B: 1.5 },
    { time: "2020-01-01T12:00:00.000000Z", CHAN: "2", A: 73.52, B: null },
    { time: "2020-01-01T12:00:00.500000Z", CHAN: null, A: 2, B: 0.25 },
    { time: "2020-01-01T12:00:01.000037Z", CHAN: "1", A: null, B: 3 },
  ]);

  // CHAN 2 holds only A, so it drops out.
  const selected = await admin.get(`/v1/databases/${database}/tables/1/data?${range}&select=B`);
  expect(await selected.json()).toEqual([
    { time: "2020-01-01T12:00:00.000000Z", CHAN: "1", B: 1.5 },
    { time: "2020-01-01T12:00:00.500000Z", CHAN: null, B: 0.25 },
    { time: "2020-01-01T12:00:01.000037Z", CHAN: "1", B: 3 },
  ]);

  const csv = await admin.get(`/v1/databases/${database}/tables/1/data?${range}&format=csv`);
  expect(csv.headers.get("content-type")).toBe("text/csv; charset=utf-8; header=present");
  expect(await csv.text()).toBe(
    "time,CHAN,A,B\n" +
      "2020-01-01T12:00:00.000000Z,1,79.23,1.5\n" +
      "2020-01-01T12:00:00.000000Z,2,73.52,\n" +
      "2020-01-01T12:00:00.500000Z,,2.0,0.25\n" +
      "2020-01-01T12:00:01.000037Z,1,,3.0\n",
  );
});

test("adding attributes to an unknown virtual channel is 422", async ({ upload }) => {
  expect((await upload.post(`${VJSON}/setup`, SETUP)).status).toBe(201);
  const res = await upload.post(`${VJSON}/commands`, {
    commands: [
      { cmdName: "addVirtualChannelAttributes", virtualChannelId: "nope", attributes: ["A"] },
    ],
  });
  expect(res.status).toBe(422);
});
