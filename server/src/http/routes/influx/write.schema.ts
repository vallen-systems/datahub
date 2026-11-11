import { z } from "@hono/zod-openapi";
import { OptionalDatabaseNameSchema } from "#http/name.schema.ts";
import type { Precision } from "./line-protocol.ts";

/** InfluxDB 1.x spellings. */
const V1_PRECISIONS = {
  n: "ns",
  ns: "ns",
  u: "us",
  ms: "ms",
  s: "s",
  m: "m",
  h: "h",
} as const satisfies Record<string, Precision>;

const PRECISION_DESCRIPTION = "The unit of the timestamps.";

// Unknown parameters are dropped: v1's `rp`, `consistency` and `u`, v2's `org` and `orgID`.
export const WriteV1QuerySchema = z
  .object({
    db: OptionalDatabaseNameSchema,
    precision: z
      .enum(Object.keys(V1_PRECISIONS) as (keyof typeof V1_PRECISIONS)[])
      .default("ns")
      .describe(
        `${PRECISION_DESCRIPTION} \`n\` is ns, \`u\` is µs, \`m\` is minutes, \`h\` is hours.`,
      ),
  })
  .transform(({ db, precision }) => ({ database: db, precision: V1_PRECISIONS[precision] }));

export const WriteV2QuerySchema = z
  .object({
    bucket: OptionalDatabaseNameSchema,
    precision: z.enum(["ns", "us", "ms", "s"]).default("ns").describe(PRECISION_DESCRIPTION),
  })
  .transform(({ bucket, precision }) => ({ database: bucket, precision }));

export const InfluxV1ErrorSchema = z
  .object({ error: z.string() })
  .describe("An InfluxDB 1.x error.")
  .openapi("InfluxV1Error");

export const InfluxV2ErrorSchema = z
  .object({ code: z.string(), message: z.string() })
  .describe("An InfluxDB 2.x error.")
  .openapi("InfluxV2Error");
