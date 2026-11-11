import { z } from "@hono/zod-openapi";
import { NAME_PATTERN } from "#http/name.schema.ts";
import { dedent } from "#utils.ts";
import {
  AttributeIdSchema,
  AttributeSchema,
  VirtualChannelIdSchema,
  VirtualChannelSchema,
} from "./common.schema.ts";
import { ABS_DATE_TIME_ID } from "./constants.ts";

const ID_KEYS = { propertyNames: { pattern: NAME_PATTERN.source } };

export const SetupSchema = z
  .object({
    attributes: z
      .record(AttributeIdSchema, AttributeSchema)
      .describe(
        dedent`
        Attributes by ID.
        Declare each attribute that a virtual channel uses here, even if the database already has it. Otherwise the server returns \`422\`.
        Do not declare \`${ABS_DATE_TIME_ID}\`. The server defines it and ignores a declaration.
        `,
      )
      .openapi(ID_KEYS),
    virtual_channels: z
      .record(VirtualChannelIdSchema, VirtualChannelSchema)
      .refine((channels) => Object.keys(channels).length > 0, "at least one virtual channel")
      .describe("Virtual channels by ID. At least one is required.")
      .openapi({ ...ID_KEYS, minProperties: 1 }),
  })
  .describe("The attributes and virtual channels of a database.")
  .openapi("VjsonSetup", {
    examples: [
      {
        attributes: {
          A: {
            type: "float32",
            descr: "Burst signal peak amplitude",
            unit: "dB",
            softLimits: [0, 134],
            format: "%.2f",
          },
          CNTS: {
            type: "uint32",
            descr: "Ring down count",
            unit: null,
            softLimits: [0, null],
            format: "%d",
          },
          E: {
            type: "float32",
            descr: "Burst signal energy",
            unit: "eu",
            softLimits: [0, 10000],
            diagramScale: "log",
            format: "%.7e",
          },
        },
        virtual_channels: {
          hits: {
            name: "Hits",
            attributes: [ABS_DATE_TIME_ID, "A", "CNTS", "E"],
          },
        },
      },
    ],
  });
export type VjsonSetup = z.infer<typeof SetupSchema>;

/**
 * What a read returns: the write grammar with its id rules loosened, because a read may list an
 * id a write could not send. An ad hoc column — what an Influx write creates — is listed as
 * `<table>.<name>` in its channel only, never in the dictionary: listable, never sendable.
 */
export const SetupReadSchema = z
  .object({
    attributes: z
      .record(z.string(), AttributeSchema)
      .describe(`Attributes by ID, \`${ABS_DATE_TIME_ID}\` included.`),
    virtual_channels: z
      .record(
        VirtualChannelIdSchema,
        VirtualChannelSchema.extend({
          attributes: z.array(z.string()).describe(
            dedent`
              The attributes in the order of the values in a data row. \`${ABS_DATE_TIME_ID}\` is first.
              A column that is not an attribute appears as \`<table>.<column>\`.
              `,
          ),
        }),
      )
      .describe("Virtual channels by ID.")
      .openapi(ID_KEYS),
  })
  .describe("The attributes and virtual channels of the database, as stored.")
  .openapi("VjsonSetupRead");
export type VjsonSetupRead = z.infer<typeof SetupReadSchema>;

export const CreateSetupResponseSchema = z
  .object({
    attributes: z.int().describe("The number of new attributes, `AbsDateTime` included."),
    virtualChannels: z.int().describe("The number of new virtual channels."),
  })
  .describe("The numbers of new objects.")
  .openapi("VjsonCreateSetupResponse");
