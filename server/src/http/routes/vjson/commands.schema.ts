import { z } from "@hono/zod-openapi";
import { dedent } from "#utils.ts";
import {
  AttributeIdSchema,
  AttributeSchema,
  VirtualChannelAttributeSchema,
  VirtualChannelIdSchema,
  VirtualChannelSchema,
} from "./common.schema.ts";
import { ABS_DATE_TIME_ID } from "./constants.ts";

export const AddAttributeCommandSchema = AttributeSchema.extend({
  cmdName: z.literal("addAttribute"),
  // The server owns the reserved definition, so accepting a client's would be a lie either way.
  attributeId: AttributeIdSchema.superRefine((id, ctx) => {
    if (id !== ABS_DATE_TIME_ID) return;
    ctx.addIssue({
      code: "custom",
      message: `Reserved attribute "${id}": the server owns its definition`,
    });
  }),
})
  // The rule rides on the command, not on `attributeId`: a `.describe()` there would overwrite the
  // shared `VjsonAttributeId` component, and the reserved id is only refused on this command.
  .describe(
    dedent`
    Adds an attribute to the setup.
    The server defines \`${ABS_DATE_TIME_ID}\`, so it refuses that ID with \`400\`.
    `,
  )
  .openapi("VjsonAddAttributeCommand", {
    examples: [
      {
        cmdName: "addAttribute",
        attributeId: "LUCY",
        type: "float32",
        unit: "mm",
        descr: "Location Uncertainty",
        format: "%.1f",
      },
    ],
  });
export type AddAttributeCommand = z.infer<typeof AddAttributeCommandSchema>;

export const AddVirtualChannelCommandSchema = VirtualChannelSchema.extend({
  cmdName: z.literal("addVirtualChannel"),
  virtualChannelId: VirtualChannelIdSchema.brand<"TableName">(),
})
  .describe(
    "Adds a virtual channel. Its attributes must be in the database or in the same request.",
  )
  .openapi("VjsonAddVirtualChannelCommand", {
    examples: [
      {
        cmdName: "addVirtualChannel",
        virtualChannelId: "events",
        name: "Located Events",
        attributes: [ABS_DATE_TIME_ID, "X", "Y", "LUCY"],
      },
    ],
  });
export type AddVirtualChannelCommand = z.infer<typeof AddVirtualChannelCommandSchema>;

export const AddVirtualChannelAttributesCommandSchema = z
  .object({
    cmdName: z.literal("addVirtualChannelAttributes"),
    virtualChannelId: VirtualChannelIdSchema.brand<"TableName">(),
    attributes: z
      .array(VirtualChannelAttributeSchema)
      // No maximum: two requests widen the same channel, so a per-request bound caps no total.
      .min(1)
      .describe(
        dedent`
        Attributes that the virtual channel does not have yet.
        The server adds them at the end of the data row. Then send rows with the new number of values.
        The server refuses \`${ABS_DATE_TIME_ID}\` with \`400\`.
        `,
      ),
  })
  .describe("Adds attributes to a virtual channel.")
  .openapi("VjsonAddVirtualChannelAttributesCommand", {
    examples: [
      {
        cmdName: "addVirtualChannelAttributes",
        virtualChannelId: "hits",
        attributes: ["max(A)"],
      },
    ],
  });
export type AddVirtualChannelAttributesCommand = z.infer<
  typeof AddVirtualChannelAttributesCommandSchema
>;

export const CommandSchema = z
  .discriminatedUnion("cmdName", [
    AddAttributeCommandSchema,
    AddVirtualChannelCommandSchema,
    AddVirtualChannelAttributesCommandSchema,
  ])
  .describe("A change to the setup, selected by `cmdName`.")
  .openapi("VjsonCommand");
export type Command = z.infer<typeof CommandSchema>;

export const ApplyCommandsRequestSchema = z
  .object({
    commands: z.array(CommandSchema).describe(
      dedent`
        The commands, in any order.
        The server applies all \`addAttribute\` commands first, then \`addVirtualChannel\`, then \`addVirtualChannelAttributes\`.
        `,
    ),
  })
  .describe("Changes to the setup. The server applies all commands or none.")
  .openapi("VjsonApplyCommandsRequest");

export const ApplyCommandsResponseSchema = z
  .object({
    addAttribute: z.int().describe("Number of applied `addAttribute` commands."),
    addVirtualChannel: z.int().describe("Number of applied `addVirtualChannel` commands."),
    addVirtualChannelAttributes: z
      .int()
      .describe("Number of applied `addVirtualChannelAttributes` commands."),
  })
  .describe("The number of applied commands for each command name.")
  .openapi("VjsonApplyCommandsResponse");
