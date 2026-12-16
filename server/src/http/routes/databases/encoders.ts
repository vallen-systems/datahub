import type { ReadRow } from "#storage/index.ts";
import type { Column } from "#types.ts";
import { TimeFormatter } from "#utils.ts";

export type Encoder = {
  contentType: string;
  /** Errors on a row it cannot render, which cancels the rows piped in. */
  encode(columns: Column[]): TransformStream<ReadRow[], Uint8Array>;
};

/** Characters per enqueued chunk. */
const CHUNK_CHARS = 64 * 1024;

/** `header`, each row's `line` joined by `separator`, then `footer`, as UTF-8. A batch ends a chunk. */
function textStream(
  header: string,
  separator: string,
  footer: string,
  line: (row: ReadRow) => string,
): TransformStream<ReadRow[], Uint8Array> {
  const utf8 = new TextEncoder();
  let before = "";
  return new TransformStream({
    start: (ctrl) => ctrl.enqueue(utf8.encode(header)),
    transform(batch, ctrl) {
      let chunk = "";
      for (const row of batch) {
        chunk += before + line(row);
        before = separator;
        if (chunk.length >= CHUNK_CHARS) {
          ctrl.enqueue(utf8.encode(chunk));
          chunk = "";
        }
      }
      if (chunk) ctrl.enqueue(utf8.encode(chunk));
    },
    flush: (ctrl) => {
      if (footer) ctrl.enqueue(utf8.encode(footer));
    },
  });
}

function toObject(columns: Column[], time: string, values: (string | number | null)[]) {
  const row: Record<string, string | number | boolean | null> = { time };
  columns.forEach((column, i) => {
    const value = values[i]!;
    row[column.name] = column.type === "bool" && value !== null ? value !== 0 : value;
  });
  return row;
}

/** A JSON array, row by row. */
export const json: Encoder = {
  contentType: "application/json",
  encode(columns) {
    const formatter = new TimeFormatter();
    return textStream("[", ",", "]", ([time, ...values]) =>
      JSON.stringify(toObject(columns, formatter.format(time), values)),
    );
  },
};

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

/**
 * Header first, also for no rows. Chunks end on whole lines. LF, no BOM. Time has fixed width:
 * pandas guesses the format from the first value and refuses a mix.
 */
export const csv: Encoder = {
  contentType: "text/csv; charset=utf-8; header=present",
  encode(columns) {
    const formatter = new TimeFormatter();
    const header = ["time", ...columns.map((c) => c.name)].join(",") + "\n";
    return textStream(header, "", "", ([time, ...values]) => {
      const cells = values.map((v, i) => toCell(columns[i]!, v));
      return [formatter.format(time), ...cells].join(",") + "\n";
    });
  },
};
