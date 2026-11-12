import type { ReadResult } from "#storage/index.ts";
import type { Column } from "#types.ts";
import { TimeFormatter } from "#utils.ts";

export type Encoder = {
  contentType: string;
  encode(result: ReadResult): AsyncGenerator<string>;
};

/** Characters per enqueued chunk. */
const CHUNK_CHARS = 64 * 1024;

/** A JSON array, row by row. */
export const json: Encoder = {
  contentType: "application/json",
  async *encode({ columns, rows }) {
    const formatter = new TimeFormatter();
    let chunk = "[";
    let separator = "";
    for await (const [time, ...values] of rows) {
      chunk += separator + JSON.stringify(toObject(columns, formatter.format(time), values));
      separator = ",";
      if (chunk.length >= CHUNK_CHARS) {
        yield chunk;
        chunk = "";
      }
    }
    yield `${chunk}]`;
  },
};

/**
 * Header first, also for no rows. Chunks end on whole lines. LF, no BOM. Time has fixed width:
 * pandas guesses the format from the first value and refuses a mix.
 */
export const csv: Encoder = {
  contentType: "text/csv; charset=utf-8; header=present",
  async *encode({ columns, rows }) {
    const formatter = new TimeFormatter();
    let chunk = ["time", ...columns.map((c) => c.name)].join(",") + "\n";
    for await (const [time, ...values] of rows) {
      const cells = values.map((v, i) => toCell(columns[i]!, v));
      chunk += [formatter.format(time), ...cells].join(",") + "\n";
      if (chunk.length >= CHUNK_CHARS) {
        yield chunk;
        chunk = "";
      }
    }
    if (chunk) yield chunk;
  },
};

function toObject(columns: Column[], time: string, values: (string | number | null)[]) {
  const row: Record<string, string | number | boolean | null> = { time };
  columns.forEach((column, i) => {
    const value = values[i]!;
    row[column.name] = column.type === "bool" && value !== null ? value !== 0 : value;
  });
  return row;
}

/** RFC 4180: quote a value holding a comma, a quote or a line break. */
const quote = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);

/** `null` is the empty cell. Floats keep a decimal point so a sampling parser never types them int. */
function toCell(column: Column, value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "string") return quote(value);
  if (column.type === "bool") return String(value !== 0);
  if (column.type === "float32" || column.type === "float64") {
    return Number.isInteger(value) ? value.toFixed(1) : String(value);
  }
  return String(value);
}
