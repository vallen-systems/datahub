// Each case checked against the Go reference, influxdata/line-protocol v2.2.1. Where we differ, a
// comment gives Go's result and why.
import { expect, test } from "vitest";
import { parseLineProtocol, type Precision } from "./line-protocol.ts";

const CASES: [text: string, expected: string[], precision?: Precision][] = [
  // float
  ["m v=1", ["1: m{} v=float:1 @0"]],
  ["m v=-1.5", ["1: m{} v=float:-1.5 @0"]],
  ["m v=.5", ["1: m{} v=float:0.5 @0"]],
  ["m v=1.", ["1: m{} v=float:1 @0"]],
  ["m v=1e3", ["1: m{} v=float:1000 @0"]],
  ["m v=1E+3", ["1: m{} v=float:1000 @0"]],
  ["m v=01.5", ["1: m{} v=float:1.5 @0"]],
  ["m v=-0", ["1: m{} v=float:0 @0"]],
  ["m v=1e-400", ["1: m{} v=float:0 @0"]],
  ["m v=1e400", ['1: error: value "1e400" for field "v" out of range']],
  ["m v=+1", ["1: error"]],
  ["m v=NaN", ["1: error"]],
  ["m v=-Inf", ["1: error"]],
  // Go: 8. Its ParseFloat takes hex and `_`; the grammar doesn't.
  ["m v=0x1p3", ['1: error: invalid float value "0x1p3" for field "v"']],
  // Go: 1000, as above.
  ["m v=1_000", ['1: error: invalid float value "1_000" for field "v"']],
  ["m v=.", ["1: error"]],
  ["m v=-", ["1: error"]],
  ["m v=1e", ["1: error"]],
  ["m v=1.5.5", ['1: error: invalid float value "1.5.5" for field "v"']],
  ["m v=e5", ["1: error"]],

  // int, stored as float8
  ["m v=9223372036854775807i", ["1: m{} v=int:9223372036854776000 @0"]],
  [
    "m v=9223372036854775808i",
    ['1: error: value "9223372036854775808i" for field "v" out of range'],
  ],
  ["m v=-9223372036854775808i", ["1: m{} v=int:-9223372036854776000 @0"]],
  ["m v=-9223372036854775809i", ["1: error"]],
  ["m v=007i", ["1: m{} v=int:7 @0"]],
  ["m v=+1i", ["1: error"]],
  ["m v=1.0i", ['1: error: invalid integer value "1.0i" for field "v"']],
  ["m v=-i", ["1: error"]],

  // uint
  ["m v=18446744073709551615u", ["1: m{} v=uint:18446744073709552000 @0"]],
  ["m v=18446744073709551616u", ["1: error"]],
  ["m v=-0u", ['1: error: invalid unsigned integer value "-0u" for field "v"']],
  ["m v=0u", ["1: m{} v=uint:0 @0"]],

  // bool
  [
    "m a=t,b=T,c=true,d=True,e=TRUE,f=f,g=F,h=false,i=False,j=FALSE",
    [
      "1: m{} a=bool:1,b=bool:1,c=bool:1,d=bool:1,e=bool:1,f=bool:0,g=bool:0,h=bool:0,i=bool:0,j=bool:0 @0",
    ],
  ],
  ["m v=tRUE", ["1: error"]],
  ["m v=truee", ["1: error"]],
  ["m v=yes", ['1: error: value for field "v" has unrecognized type']],

  // string: only \" and \\ are escapes
  ['m v="a\\"b"', ['1: m{} v=string:"a\\"b" @0']],
  ['m v="a\\\\b"', ['1: m{} v=string:"a\\\\b" @0']],
  ['m v="a\\nb"', ['1: m{} v=string:"a\\\\nb" @0']],
  ['m v="a\nb"', ['1: m{} v=string:"a\\nb" @0']],
  ['m v=""', ['1: m{} v=string:"" @0']],
  ['m v="a\\\\"', ['1: m{} v=string:"a\\\\" @0']],
  ['m v="\\x"', ['1: m{} v=string:"\\\\x" @0']],
  ['m v="open', ['1: error: expected closing quote for string field "v"']],
  ["m v='x'", ["1: error"]],
  ['m v="tab\there"', ['1: m{} v=string:"tab\\there" @0']],
  ['m s="a",v=1', ['1: m{} s=string:"a",v=float:1 @0']],
  ['m s="a" 5000', ['1: m{} s=string:"a" @5']],
  ['m s="a""', ['1: error: unexpected character "\\"" after fields']],
  ['m s="\n\n', ["1: error"]],

  // escape
  ["c\\ pu v=1", ["1: c pu{} v=float:1 @0"]],
  ["c\\,pu v=1", ["1: c,pu{} v=float:1 @0"]],
  ["c\\=pu v=1", ["1: c\\=pu{} v=float:1 @0"]],
  ["cpu\\\\ v=1", ["1: error"]],
  ["cpu\\\\\\ x v=1", ["1: cpu\\\\ x{} v=float:1 @0"]],
  ["m,a\\=b=c\\,d v=1", ['1: m{"a=b":"c,d"} v=float:1 @0']],
  ["m,a=b\\ c v=1", ['1: m{"a":"b c"} v=float:1 @0']],
  ["m a\\=b=1", ["1: m{} a=b=float:1 @0"]],
  ['m "a"=1', ['1: m{} "a"=float:1 @0']],
  ["m\\ v=1", ["1: error"]],
  ["=x v=1", ["1: =x{} v=float:1 @0"]],
  ["m,a=b\\\\ v=1", ["1: error"]],
  ["m,\\ =e v=1", ['1: m{" ":"e"} v=float:1 @0']],

  // tags
  ["m,a=b,c=d v=1", ['1: m{"a":"b","c":"d"} v=float:1 @0']],
  ["m,a=b=c v=1", ['1: error: expected tag key or field but found "="']],
  ["m,a v=1", [`1: error: expected '=' after tag key "a", got " "`]],
  ["m,a", ["1: error"]],
  ["m,a= v=1", ['1: error: expected tag value after tag key "a", got " "']],
  ["m,=b v=1", ["1: error"]],
  ["m, a=b v=1", ['1: error: expected tag key after comma, got " "']],
  // Go: {"a":"c"}, the last one wins.
  ["m,a=b,a=c v=1", ['1: error: duplicate tag key "a"']],
  ["m,a=b, v=1", ["1: error"]],
  ["m,a=x\u0001y v=1", ["1: error"]],
  ["m,a=x\ty v=1", ["1: error"]],

  // fields
  // Go: both. InfluxDB 3 refuses it too.
  ["m v=1,v=2", ['1: error: duplicate field key "v"']],
  ["m", ["1: error: expected field key but none found"]],
  ["m,a=b", ["1: error"]],
  ["m ", ["1: error"]],
  ["m v=1,", ["1: error"]],
  ["m v=1,,w=2", ["1: error"]],
  ["m v=", ["1: error"]],
  ["m v= 1", ["1: error"]],
  ["m =1", ['1: error: invalid character "=" at start of field key']],
  ["m v", [`1: error: want '=' after field key "v", found end of line`]],
  ["m v=1\u000b", ["1: error"]],

  // space
  ["  m v=1", ["1: m{} v=float:1 @0"]],
  ["\tm v=1", ['1: error: invalid character "\\t" at start of measurement name']],
  ["m  v=1", ["1: m{} v=float:1 @0"]],
  ["m v=1  5000", ["1: m{} v=float:1 @5"]],
  ["m v=1 5000  ", ["1: m{} v=float:1 @5"]],
  ["m v=1 5000\n", ["1: m{} v=float:1 @5"]],
  ["m v=1\r\n", ["1: m{} v=float:1 @0"]],
  ["m v=1\rm v=2", ["1: error"]],
  ["m v=1\r", ["1: m{} v=float:1 @0"]],
  ["m v=1\t5000", ["1: error"]],
  ["m v=1 5000 6000", ["1: error"]],
  ["m v=1 5000\r\n\r\nm v=2 6000", ["1: m{} v=float:1 @5", "3: m{} v=float:2 @6"]],
  ["m\u00A0v=1", ["1: error"]],

  // comment
  ["# hello\nm v=1", ["2: m{} v=float:1 @0"]],
  ["   # indented\nm v=1", ["2: m{} v=float:1 @0"]],
  // Go: error, it refuses a tab or control character in a comment.
  ["#\t\u0001x", []],
  ["m v=1 # trailing", ['1: error: invalid timestamp "# trailing"']],
  ["#\r\nm v=1", ["2: m{} v=float:1 @0"]],

  // time: sub-µs digits floored
  ["m v=1 -1000", ["1: m{} v=float:1 @-1"]],
  ["m v=1 -1001", ["1: m{} v=float:1 @-2"]],
  ["m v=1 1001", ["1: m{} v=float:1 @1"]],
  ["m v=1 -0", ["1: m{} v=float:1 @0"]],
  ["m v=1 1-2", ['1: error: invalid timestamp "1-2"']],
  ["m v=1 -", ["1: error"]],
  ["m v=1 1e9", ["1: error"]],
  // Go: accepted. Beyond 2^53 µs, which a number can't hold exactly.
  ["m v=1 9223372036854775807", ["1: error: timestamp 9223372036854775807 out of range"]],
  ["m v=1 1700000000123456000", ["1: m{} v=float:1 @1700000000123456"]],
  ["m v=1 1700000000123", ["1: m{} v=float:1 @1700000000123000"], "ms"],
  ["m v=1 1700000000", ["1: m{} v=float:1 @1700000000000000"], "s"],
  ["m v=1 1700000000123456", ["1: m{} v=float:1 @1700000000123456"], "us"],
  ["m v=1 9007199254740", ["1: m{} v=float:1 @9007199254740000"], "ms"],
  // Go: accepted, as above.
  ["m v=1 9007199254741", ["1: error"], "ms"],
  ["m v=1 -5", ["1: m{} v=float:1 @-5000000"], "s"],
  ["m v=1 28333333", ["1: m{} v=float:1 @1699999980000000"], "m"],
  ["m v=1 472222", ["1: m{} v=float:1 @1699999200000000"], "h"],

  // batch
  // Go: error for the whole body. We keep the good lines.
  ["m v=1\nbad\nm v=2\n", ["1: m{} v=float:1 @0", "2: error", "3: m{} v=float:2 @0"]],
  ["", []],
  ["\n\n", []],
  // Go: error for the whole body, as above.
  ['m s="a\nb" x\nm v=1', ["1: error", "3: m{} v=float:1 @0"]],

  // utf8
  ["mé,tä=ü v=1", ['1: mé{"tä":"ü"} v=float:1 @0']],
];

/** `line: point` or `line: error: message` per line that holds either, in line order. Times in µs. */
function outcome(text: string, precision: Precision): string[] {
  const { rows, errors } = parseLineProtocol(text, { precision, defaultTime: 0 });
  const items: [number, string][] = errors.map((e) => [e.line, `error: ${e.message}`]);
  for (const row of rows) {
    const fields = [...row.fields].map(([key, v]) => `${key}=${v.kind}:${JSON.stringify(v.value)}`);
    const tags = JSON.stringify(row.tags);
    items.push([row.line, `${row.measurement}${tags} ${fields.join(",")} @${row.time}`]);
  }
  return items.sort(([a], [b]) => a - b).map(([line, item]) => `${line}: ${item}`);
}

/** A bare `N: error` checks only that line N failed, not why. */
const matching = (expected: string[]) =>
  expected.map((e) => (e.endsWith(": error") ? expect.stringMatching(`^${e}: `) : e));

test.for(CASES)("%j", ([text, expected, precision = "ns"]) => {
  expect(outcome(text, precision)).toEqual(matching(expected));
});

test("a line without a timestamp takes the default time, truncated to the precision", () => {
  const { rows } = parseLineProtocol("m v=1", { precision: "s", defaultTime: 1_500_000 });
  expect(rows[0]!.time).toBe(1_000_000);
});

test("a long invalid float is refused quickly", () => {
  const start = performance.now();
  const { errors } = parseLineProtocol(`m v=${"1".repeat(100_000)}x`, {
    precision: "ns",
    defaultTime: 0,
  });
  expect(errors).toEqual([{ line: 1, message: expect.stringMatching(/^invalid float value/) }]);
  expect(performance.now() - start).toBeLessThan(1000);
});
