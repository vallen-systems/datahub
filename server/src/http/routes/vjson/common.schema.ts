/**
 * Every component name under these routes is prefixed `Vjson`, without exception: one document
 * carries several languages, and `Attribute` here is the wire shape with `descr` and
 * `softLimits`, not the domain's. Prefixing only the names that might collide gets forgotten.
 */
import { z } from "@hono/zod-openapi";
import { MAX_DESCRIPTION_LENGTH, MAX_NAME_LENGTH, MAX_SYMBOL_LENGTH } from "#http/limits.ts";
import { NAME_PATTERN, OptionalDatabaseNameSchema } from "#http/name.schema.ts";
import { dedent } from "#utils.ts";
import { ColumnSyntaxError, parseColumn } from "./column.ts";
import { ABS_DATE_TIME_ID, DELTA_T_WIRE } from "./constants.ts";

export const AttributeIdSchema = z
  .string()
  .regex(NAME_PATTERN)
  .describe("The ID of the attribute. It is unique in the database.")
  .openapi("VjsonAttributeId");

/** Stated once: the `attributes` tuple below has to spell this name into a `$ref` by hand. */
const VIRTUAL_CHANNEL_ATTRIBUTE = "VjsonVirtualChannelAttribute";

/**
 * One statement of the column language: `parseColumn` judges it, the description below publishes
 * it. A union of branches would carry the grammar machine-readably, but cannot word its own
 * refusals — it needs an `error` map restating the language a second time. Re-add both together,
 * and only for a consumer that reads them: a generated client that validates at runtime.
 */
export const VirtualChannelAttributeSchema = z
  .string()
  .check((ctx) => {
    try {
      parseColumn(ctx.value);
    } catch (err) {
      if (!(err instanceof ColumnSyntaxError)) throw err;
      ctx.issues.push({ code: "custom", message: err.message, input: ctx.value });
    }
  })
  .describe(
    dedent`
    An attribute ID or a function entry.
    A function entry, e.g. \`min(TEMP1)\`, is a column.
    In each data row, the client sends the minimum of the \`TEMP1\` values since the previous row. The server does not calculate it.

    - \`nbVals(attr)\`: Count (number of values)
    - \`min(attr)\`: Minimum
    - \`max(attr)\`: Maximum
    - \`sum(attr)\`: Sum
    - \`avg(attr)\`: Average
    - \`var(attr)\`: Variance
    - \`stdDev(attr)\`: Standard deviation
    - \`first(attr)\`: First value
    - \`last(attr)\`: Last value
    - \`deltaT()\`: Time difference in seconds

    The function names are case-insensitive.
    The column name is the function name and the attribute ID, e.g. \`min(TEMP1)\`.
    The server changes \`nbVals\` to \`count\` and \`stdDev\` to \`stddev\`. The column of \`deltaT()\` is \`_deltaT\`.
    `,
  )
  .openapi(VIRTUAL_CHANNEL_ATTRIBUTE, {
    examples: ["TEMP1", "min(TEMP1)", DELTA_T_WIRE],
  });
export type VjsonVirtualChannelAttribute = z.infer<typeof VirtualChannelAttributeSchema>;

export const VirtualChannelIdSchema = z
  .string()
  .regex(NAME_PATTERN)
  .describe("The ID of the virtual channel. It is unique in the database.")
  .openapi("VjsonVirtualChannelId");

export const AttributeTypeSchema = z
  .enum([
    "dateTime",
    "int16",
    "uint16",
    "int32",
    "uint32",
    "int64",
    "uint64",
    "float32",
    "float64",
    // "string",
  ])
  .describe(
    dedent`
    The type of the values.
    Only \`${ABS_DATE_TIME_ID}\` can have the type \`dateTime\`. For another attribute, the server returns \`422\`.
    The server does not check the values against the type.
    `,
  )
  .openapi("VjsonAttributeType");
export type VjsonAttributeType = z.infer<typeof AttributeTypeSchema>;

export const AttributeUnitSchema = z
  .string()
  .max(MAX_SYMBOL_LENGTH)
  .describe("The unit of the values.")
  .openapi({ examples: ["dBAE", "°C", "mA", "mm/s"] });

export const AttributeScaleSchema = z
  .enum(["lin", "log"])
  .describe("The scale of the axis in diagrams.")
  .openapi("VjsonAttributeScale");
export type VjsonAttributeScale = z.infer<typeof AttributeScaleSchema>;

export const AttributeLimitsSchema = z
  .array(z.number().nullable())
  .max(2)
  .describe("The expected range `[min, max]`, only for display. A missing limit is `null`.");
export type VjsonAttributeLimits = z.infer<typeof AttributeLimitsSchema>;

export const AttributeFormatSchema = z
  .string()
  .max(MAX_SYMBOL_LENGTH)
  .describe("The display format in printf syntax. The server does not check it against the type.")
  .openapi({ examples: ["%.1f", "%g", "%d"] });

export const AttributeSchema = z
  .object({
    type: AttributeTypeSchema,
    descr: z
      .string()
      .max(MAX_DESCRIPTION_LENGTH)
      .nullish()
      .describe("The description of the attribute."),
    unit: AttributeUnitSchema.nullish(),
    diagramScale: AttributeScaleSchema.optional(),
    softLimits: AttributeLimitsSchema.optional(),
    format: AttributeFormatSchema.nullish(),
  })
  .describe("A measured quantity.")
  .openapi("VjsonAttribute", {
    examples: [
      {
        type: "float32",
        unit: "°C",
        descr: "Outside temperature",
        diagramScale: "lin",
        softLimits: [-60, 100],
        format: "%.1f",
      },
    ],
  });
export type VjsonAttribute = z.infer<typeof AttributeSchema>;

export const VirtualChannelSchema = z
  .object({
    name: z.string().min(1).max(MAX_NAME_LENGTH).nullish().describe("The display name."),
    descr: z
      .string()
      .max(MAX_DESCRIPTION_LENGTH)
      .nullish()
      .describe("The description of the virtual channel."),
    prop: z
      .array(z.string().max(MAX_SYMBOL_LENGTH))
      .max(16)
      .nullish()
      .describe("Properties of the virtual channel. `HIT` and `STATUS` make `CHAN` a tag.")
      .openapi({ examples: [["HIT"], ["STATUS"]] }),
    attributes: z
      .tuple([z.literal(ABS_DATE_TIME_ID)], VirtualChannelAttributeSchema)
      .openapi({
        // Zod 4.4 renders a tuple's `rest` as nothing at all, leaving every entry after the
        // first unconstrained in the document. State it by hand until that is fixed.
        items: { $ref: `#/components/schemas/${VIRTUAL_CHANNEL_ATTRIBUTE}` },
        // Nor does it count the prefix, so without this the document would call `[]` valid.
        // No maximum: a width two requests build up is a state rule, never a bound here.
        minItems: 1,
      })
      .describe(
        `The attributes in the order of the values in a data row. \`${ABS_DATE_TIME_ID}\` is first. A virtual channel can have only \`${ABS_DATE_TIME_ID}\`.`,
      ),
  })
  .describe("A group of attributes that the client measures at the same time.")
  .openapi("VjsonVirtualChannel", {
    examples: [{ name: "Weather station", attributes: [ABS_DATE_TIME_ID, "TEMP1", "min(TEMP1)"] }],
  });
export type VjsonVirtualChannel = z.infer<typeof VirtualChannelSchema>;

export const DatabaseQuerySchema = z.object({
  database: OptionalDatabaseNameSchema,
});
