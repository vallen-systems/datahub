import { z } from "@hono/zod-openapi";
import { type Permission, PERMISSIONS } from "#auth.ts";
import { InstantSchema } from "#http/instant.schema.ts";
import { DatabaseNameSchema, TokenNameSchema } from "#http/name.schema.ts";

/** Plain text: Scalar and the docs site show it verbatim. */
const PERMISSION_DESCRIPTIONS = {
  admin: "Manage databases and tokens. Includes all other permissions.",
  "database:read": "Read databases, tables and data, e.g. from Grafana.",
  "database:write": "Write tables, columns and data.",
  "database:reset": 'Delete all tables and data of a database. Must name its databases, not "*".',
} satisfies Record<Permission, string>;

const PermissionSchema = z.enum(PERMISSIONS).openapi("Permission", {
  description: "What a token may do, on each of its databases.",
  "x-enumDescriptions": PERMISSION_DESCRIPTIONS,
});

const PermissionsSchema = z.array(PermissionSchema).describe("The permissions of the token.");

export const TokenParamsSchema = z.object({
  name: z.string().min(1).brand<"TokenName">().describe("The name of the token."),
});

const ALL_DATABASES = z
  .literal("*")
  .describe("All databases, including databases that you create later.");

/**
 * Wire shape only, flat and symmetric with the GET shape. `databases` is required: "all databases"
 * is stated, never omitted. The mint rules live in generateToken; `min(1)` only advertises
 * `minItems`.
 *
 * Absent `expiresAt` means non-expiring; no value says that.
 */
export const CreateTokenRequestSchema = z
  .object({
    name: TokenNameSchema,
    permissions: PermissionsSchema.min(1),
    databases: z
      .union([ALL_DATABASES, z.array(DatabaseNameSchema)])
      .describe("The databases that the permissions of the token apply to."),
    expiresAt: InstantSchema.optional()
      .describe(
        "When the token expires. Must be in the future. Omit for a token that never expires.",
      )
      .openapi({ examples: ["2099-01-01T00:00:00Z"] }),
  })
  .openapi("CreateTokenRequest", {
    examples: [{ name: "uploader", permissions: ["database:write"], databases: ["plant-a"] }],
  });

export type CreateTokenRequestInput = z.input<typeof CreateTokenRequestSchema>;

/** The read shape, symmetric with the create shape: handlers encode a domain token through it. */
export const TokenSchema = z
  .object({
    name: z.string().describe("The name of the token."),
    prefix: z.string().describe("First 8 characters of the secret."),
    permissions: PermissionsSchema,
    databases: z
      .union([ALL_DATABASES, z.array(z.string())])
      .describe("The databases that the permissions of the token apply to."),
    createdAt: InstantSchema.describe("When the token was created."),
    expiresAt: InstantSchema.optional()
      .describe("When the token expires.")
      .openapi({ examples: ["2099-01-01T00:00:00Z"] }),
    lastUsedAt: InstantSchema.optional().describe("Approximately when the token was last used."),
    createdBy: z
      .string()
      .optional()
      .describe(
        "The name of the token that created this token. That token may since have been deleted, or another token may now have its name.",
      ),
  })
  .openapi("Token");

export type TokenInput = z.input<typeof TokenSchema>;

/** Unnamed on purpose: an array component would only add a hop over the item's `$ref`. */
export const TokenListSchema = z.array(TokenSchema);

/** The one response that carries a secret. `allOf` over `Token` in the document. */
export const CreateTokenResponseSchema = TokenSchema.extend({
  secret: z.string().describe("The secret, shown in this response only."),
}).openapi("CreateTokenResponse");

export type CreateTokenResponseInput = z.input<typeof CreateTokenResponseSchema>;
