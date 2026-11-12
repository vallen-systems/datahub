import { expect, test } from "vitest";
import type { ReadResult, ReadRow } from "#storage/index.ts";
import { field, tag } from "#test-utils.ts";
import type { Column, EpochMicroseconds } from "#types.ts";
import { csv, json, type Encoder } from "./encoders.ts";

const COLUMNS: Column[] = [tag("site"), field("on", "bool"), field("temp"), field("n", "int64")];
const ROWS: ReadRow[] = [
  [0 as EpochMicroseconds, 'a"b', 1, 20.5, 3],
  [1 as EpochMicroseconds, null, 0, 2, null],
];

async function encode(encoder: Encoder) {
  const result: ReadResult = {
    columns: COLUMNS,
    rows: (async function* () {
      yield* ROWS;
    })(),
  };
  let text = "";
  for await (const chunk of encoder.encode(result)) text += chunk;
  return text;
}

test("json renders an object per row", async () => {
  expect(JSON.parse(await encode(json))).toEqual([
    { time: "1970-01-01T00:00:00.000000Z", site: 'a"b', on: true, temp: 20.5, n: 3 },
    { time: "1970-01-01T00:00:00.000001Z", site: null, on: false, temp: 2, n: null },
  ]);
});

test("csv quotes, renders null empty and floats with a decimal point", async () => {
  expect(await encode(csv)).toBe(
    "time,site,on,temp,n\n" +
      '1970-01-01T00:00:00.000000Z,"a""b",true,20.5,3\n' +
      "1970-01-01T00:00:00.000001Z,,false,2.0,\n",
  );
});
