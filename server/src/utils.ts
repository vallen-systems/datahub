import type { EpochMicroseconds } from "#types.ts";

/** Strip the common indentation from a template literal, aligning multi-line values. */
export function dedent(template: TemplateStringsArray, ...values: unknown[]): string {
  let strings = [...template];

  // Drop the trailing line break and the indentation of the closing backtick.
  strings[strings.length - 1] = strings[strings.length - 1]!.replace(/\r?\n[\t ]*$/, "");

  // Smallest indentation of all non-blank lines. The parts are joined with a non-whitespace marker
  // so that placeholders count as line content; each match is a line break plus its indentation.
  const joined = strings.join("\u0000");
  const lineIndents = joined.includes("\n") ? joined.match(/\n[\t ]*(?=[^\t\n\r ])/g) : null;
  let indent = Infinity;
  for (const lineIndent of lineIndents ?? []) {
    indent = Math.min(indent, lineIndent.length - 1);
  }
  if (indent > 0 && Number.isFinite(indent)) {
    const pattern = new RegExp(`\n[\t ]{0,${indent}}`, "g"); // {0,n} also clears blank lines
    strings = strings.map((str) => str.replace(pattern, "\n"));
  }

  // Drop the leading line break after the opening backtick.
  strings[0] = strings[0]!.replace(/^\r?\n/, "");

  // Interpolate, aligning multi-line values with the indentation of their placeholder.
  let result = strings[0];
  for (const [i, value] of values.entries()) {
    const align = /(?:^|\n)([\t ]*)$/.exec(result)?.[1] ?? "";
    result += String(value).replaceAll("\n", `\n${align}`) + strings[i + 1];
  }
  return result;
}

/**
 * Truncates sub-microsecond precision. Exact from 1684 to 2255; beyond, rounded to what a `number`
 * holds.
 */
export function toEpochMicroseconds(instant: Temporal.Instant): EpochMicroseconds {
  return Number(instant.epochNanoseconds / 1000n) as EpochMicroseconds;
}

export function fromEpochMicroseconds(us: EpochMicroseconds): Temporal.Instant {
  return Temporal.Instant.fromEpochNanoseconds(BigInt(us) * 1000n);
}

const DAY_US = 86_400_000_000;

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/**
 * Same output as `fromEpochMicroseconds(us).toString({ fractionalSecondDigits: 6 })`, ~9× faster.
 * Caches the date of the last day: a read's times mostly share one.
 */
export class TimeFormatter {
  private dayStart = NaN;
  private date = "";

  format(us: EpochMicroseconds): string {
    const inDay = ((us % DAY_US) + DAY_US) % DAY_US;
    const dayStart = us - inDay;
    if (dayStart !== this.dayStart) {
      this.dayStart = dayStart;
      this.date = new Date(dayStart / 1000).toISOString().slice(0, -13);
    }
    const s = Math.floor(inDay / 1e6);
    return `${this.date}${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}.${pad(inDay % 1e6, 6)}Z`;
  }
}
