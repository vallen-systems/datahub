import type { OpenAPIHono } from "@hono/zod-openapi";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const DISPLAY_NAME = "x-displayName";

// The library exports only the wrapper union, so the plain config comes off the method that takes it.
export type OpenAPIConfig = Parameters<OpenAPIHono["getOpenAPI31Document"]>[0];

type TagObject = NonNullable<OpenAPIConfig["tags"]>[number];

/** The prose of the document, in `descriptions/`. */
export function readDescription(name: string): string {
  return readFileSync(resolve(import.meta.dirname, "descriptions", `${name}.md`), "utf8").trimEnd();
}

export const TAGS = [
  { name: "databases", description: readDescription("databases"), [DISPLAY_NAME]: "Databases" },
  { name: "tokens", description: readDescription("tokens"), [DISPLAY_NAME]: "Tokens" },
  { name: "vjson", description: readDescription("vjson"), [DISPLAY_NAME]: "Upload (vJSON)" },
  { name: "influx", description: readDescription("influx"), [DISPLAY_NAME]: "Upload (InfluxDB)" },
] as const satisfies readonly TagObject[];

export type Tag = (typeof TAGS)[number]["name"];
