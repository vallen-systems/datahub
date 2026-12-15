// InfluxDB line protocol → rows. One cursor over the text, a sticky regex per element.

export type Precision = "ns" | "us" | "ms" | "s" | "m" | "h";

export type LpValue =
  { kind: "float" | "int" | "uint" | "bool"; value: number } | { kind: "string"; value: string };

export type LpRow = {
  line: number;
  measurement: string;
  tags: Record<string, string>;
  fields: Map<string, LpValue>;
  /** Epoch µs. */
  time: number;
};

export type LpError = { line: number; message: string };

// A backslash escapes `, ` (measurement) or `, =` (keys, tag values); otherwise it is literal.
const MEASUREMENT = /(?:\\[ ,]|[^ ,\p{Cc}])+/uy;
const KEY = /(?:\\[ ,=]|[^ ,=\p{Cc}])+/uy;
// Only `\"` and `\\` are escapes; a string may span lines.
const STRING = /"(?:[^"\\]|\\[\s\S])*"/y;
const BARE_VALUE = /[^ ,\r\n]*/y;
const TIMESTAMP = /-?\d+/y;
const FLOAT = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const BOOLS = new Map([
  ...["t", "T", "true", "True", "TRUE"].map((s): [string, number] => [s, 1]),
  ...["f", "F", "false", "False", "FALSE"].map((s): [string, number] => [s, 0]),
]);
const INTEGERS = {
  i: { kind: "int", name: "integer", digits: /^-?\d+$/, min: -(2n ** 63n), max: 2n ** 63n - 1n },
  u: { kind: "uint", name: "unsigned integer", digits: /^\d+$/, min: 0n, max: 2n ** 64n - 1n },
} as const;
const MAX_US = BigInt(Number.MAX_SAFE_INTEGER);
export const MAX_ERRORS = 100;
const UNIT_NS = {
  ns: 1n,
  us: 1_000n,
  ms: 1_000_000n,
  s: 1_000_000_000n,
  m: 60_000_000_000n,
  h: 3_600_000_000_000n,
};

class LineError extends Error {
  /** Where the error is; parsing resumes after that physical line. */
  pos: number;
  constructor(message: string, pos: number) {
    super(message);
    this.pos = pos;
  }
}

type Fail = (message: string) => never;

const q = (s: string) => JSON.stringify(s);

/** LF, CR LF, CR at end of input, or end of input. */
function isEol(s: string, i: number): boolean {
  if (i >= s.length || s[i] === "\n") return true;
  return s[i] === "\r" && (i + 1 >= s.length || s[i + 1] === "\n");
}

function bareValue(raw: string, key: string, fail: Fail): LpValue {
  const bool = BOOLS.get(raw);
  if (bool !== undefined) return { kind: "bool", value: bool };
  const suffix = raw.slice(-1);
  if (suffix === "i" || suffix === "u") {
    const int = INTEGERS[suffix];
    const digits = raw.slice(0, -1);
    if (!int.digits.test(digits)) fail(`invalid ${int.name} value ${q(raw)} for field ${q(key)}`);
    const v = BigInt(digits);
    if (v < int.min || v > int.max) fail(`value ${q(raw)} for field ${q(key)} out of range`);
    return { kind: int.kind, value: Number(v) };
  }
  if (FLOAT.test(raw)) {
    const v = Number(raw);
    if (!Number.isFinite(v)) fail(`value ${q(raw)} for field ${q(key)} out of range`);
    return { kind: "float", value: v };
  }
  if (/^-?[\d.]/.test(raw)) fail(`invalid float value ${q(raw)} for field ${q(key)}`);
  return fail(`value for field ${q(key)} has unrecognized type`);
}

function stringValue(quoted: string | undefined, key: string, fail: Fail): LpValue {
  if (quoted === undefined) fail(`expected closing quote for string field ${q(key)}`);
  return { kind: "string", value: quoted.slice(1, -1).replace(/\\(["\\])/g, "$1") };
}

function floorDiv(a: bigint, b: bigint): bigint {
  const d = a / b;
  return a % b < 0n ? d - 1n : d;
}

/** Timestamp text → epoch µs, sub-µs digits floored. Refuses what a number can't hold exactly. */
function toMicroseconds(ts: string, unitNs: bigint, fail: Fail): number {
  const us = floorDiv(BigInt(ts) * unitNs, 1000n);
  if (us > MAX_US || us < -MAX_US) fail(`timestamp ${ts} out of range`);
  return Number(us);
}

/** The point at `i` and the index of the EOL after it. */
function parseLine(
  s: string,
  i: number,
  line: number,
  unitNs: bigint,
  defaultTime: number,
): { row: LpRow; end: number } {
  const take = (re: RegExp): string | undefined => {
    re.lastIndex = i;
    const m = re.exec(s);
    if (m) i = re.lastIndex;
    return m?.[0];
  };
  const fail: Fail = (message) => {
    throw new LineError(message, i);
  };
  const at = () => (isEol(s, i) ? "end of line" : q(s.charAt(i)));
  const unescape = (t: string) => t.replace(/\\([ ,=])/g, "$1");

  const measurement = take(MEASUREMENT)?.replace(/\\([ ,])/g, "$1");
  if (measurement === undefined) fail(`invalid character ${at()} at start of measurement name`);

  const tags = Object.create(null) as Record<string, string>;
  while (s[i] === ",") {
    i++;
    const key = take(KEY);
    if (key === undefined) fail(`expected tag key after comma, got ${at()}`);
    if (s[i] !== "=") fail(`expected '=' after tag key ${q(key)}, got ${at()}`);
    i++;
    const value = take(KEY);
    if (value === undefined) fail(`expected tag value after tag key ${q(key)}, got ${at()}`);
    const name = unescape(key);
    if (name in tags) fail(`duplicate tag key ${q(key)}`);
    tags[name] = unescape(value);
  }
  if (isEol(s, i)) fail("expected field key but none found");
  if (s[i] !== " ") fail(`expected tag key or field but found ${at()}`);
  while (s[i] === " ") i++;

  const fields = new Map<string, LpValue>();
  for (;;) {
    const key = take(KEY);
    if (key === undefined) fail(`invalid character ${at()} at start of field key`);
    if (s[i] !== "=") fail(`want '=' after field key ${q(key)}, found ${at()}`);
    i++;
    const value =
      s[i] === '"' ? stringValue(take(STRING), key, fail) : bareValue(take(BARE_VALUE)!, key, fail);
    const name = unescape(key);
    if (fields.has(name)) fail(`duplicate field key ${q(key)}`);
    fields.set(name, value);
    if (s[i] !== ",") break;
    i++;
  }
  if (!isEol(s, i) && s[i] !== " ") fail(`unexpected character ${at()} after fields`);

  while (s[i] === " ") i++;
  let time = defaultTime;
  if (!isEol(s, i)) {
    const from = i;
    const ts = take(TIMESTAMP);
    while (s[i] === " ") i++;
    if (ts === undefined || !isEol(s, i)) {
      const lf = s.indexOf("\n", from);
      fail(`invalid timestamp ${q(s.slice(from, lf < 0 ? s.length : lf))}`);
    }
    time = toMicroseconds(ts, unitNs, fail);
  }
  return { row: { line, measurement, tags, fields, time }, end: i };
}

export function parseLineProtocol(
  s: string,
  options: { precision: Precision; defaultTime: number },
): { rows: LpRow[]; errors: LpError[]; complete: boolean } {
  const unitNs = UNIT_NS[options.precision];
  // Truncated to the precision, as if sent as a timestamp.
  const unitUs = Math.max(1, Number(unitNs) / 1000);
  const defaultTime = options.defaultTime - (options.defaultTime % unitUs);

  const rows: LpRow[] = [];
  const errors: LpError[] = [];
  let line = 1;
  let i = 0;
  while (i < s.length && errors.length < MAX_ERRORS) {
    const start = i;
    while (s[i] === " ") i++;
    // A comment runs to the end of its line.
    if (s[i] !== "#" && !isEol(s, i)) {
      try {
        const { row, end } = parseLine(s, i, line, unitNs, defaultTime);
        rows.push(row);
        i = end;
      } catch (e) {
        if (!(e instanceof LineError)) throw e;
        errors.push({ line, message: e.message });
        i = e.pos;
      }
    }
    const lf = s.indexOf("\n", i);
    i = lf < 0 ? s.length : lf + 1;
    line += s.slice(start, i).split("\n").length - 1;
  }
  return { rows, errors, complete: errors.length < MAX_ERRORS || i >= s.length };
}
