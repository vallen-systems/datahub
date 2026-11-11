import { z } from "@hono/zod-openapi";

/** One offending field of a body that failed validation. */
const ValidationIssueSchema = z.object({
  // A dot path rather than the RFC's JSON Pointer: it reads better.
  field: z
    .string()
    .describe('Dot path of the offending field, e.g. "virtual_channels.vc1.attributes".'),
  detail: z.string().describe("Why that field was rejected."),
  code: z.string().describe('Machine-readable reason, e.g. "invalid_type".'),
});

/**
 * RFC 9457 problem details: https://www.rfc-editor.org/rfc/rfc9457#section-3.
 * No `type` yet, which means `about:blank`: no semantics beyond the status code.
 */
export const ProblemSchema = z
  .object({
    status: z.int().describe("The HTTP status code of the response."),
    title: z.string().describe("The status code's reason phrase."),
    detail: z.string().optional().describe("What went wrong with this request."),
    errors: z
      .array(ValidationIssueSchema)
      .optional()
      .describe("The fields of the request that are not valid."),
    message: z
      .string()
      .describe("Same as `detail`, or `title` if there is no `detail`. Use `detail` instead.")
      .openapi({ deprecated: true }),
  })
  .openapi("Problem", {
    examples: [
      {
        status: 400,
        title: "Bad Request",
        detail: "Validation failed",
        errors: [
          {
            field: "name",
            detail: "Invalid input: expected string, received number",
            code: "invalid_type",
          },
        ],
        message: "Validation failed",
      },
    ],
  });
export type Problem = z.infer<typeof ProblemSchema>;
