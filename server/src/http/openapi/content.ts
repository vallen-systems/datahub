import type { z } from "@hono/zod-openapi";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ProblemSchema } from "#http/error.schema.ts";
import { createProblem, type ProblemOverrides } from "#http/error.ts";

/**
 * Content-map builders for route configs. Noun names by exception to the verb-first convention:
 * they sit in declarative config positions and name what the entry *is* — `201: jsonContent(...)`.
 * Position-agnostic: the same builder serves a response entry and, behind `body:`, a request body.
 */
export function jsonContent<T extends z.ZodType>(schema: T, description: string) {
  return { content: { "application/json": { schema } }, description };
}

/**
 * For `body:` only, and mandatory there: without `required`, a request with no Content-Type skips
 * validation.
 */
export function jsonContentRequired<T extends z.ZodType>(schema: T, description: string) {
  return { ...jsonContent(schema, description), required: true as const };
}

/**
 * Every error this API answers with is an RFC 9457 problem: https://www.rfc-editor.org/rfc/rfc9457.
 * Named examples, one per cause the description states; each states only what the status does not
 * already imply, and `createProblem` derives the rest — the same function the handlers answer
 * with, so the two cannot drift. Per-cause examples belong here, on the media type: the one on
 * `ProblemSchema` is a component and shows under every status that states none of its own.
 *
 * Which is why these are optional. Omit them where the offending fields depend on the request and
 * no single sample is honest under every operation — the component example stands in there. That
 * example is a 400, so any other status without examples gets a bare one of its own.
 */
export function problemContent(
  status: ContentfulStatusCode,
  description: string,
  examples?: Record<string, ProblemOverrides>,
) {
  const named = examples ?? (status === 400 ? undefined : { default: {} });
  return {
    content: {
      "application/problem+json": {
        schema: ProblemSchema,
        ...(named && {
          examples: Object.fromEntries(
            Object.entries(named).map(([name, overrides]) => [
              name,
              { value: createProblem(status, overrides) },
            ]),
          ),
        }),
      },
    },
    description,
  };
}

/** One response-map entry as `problemContent` builds it, named for the signatures that carry it. */
export type ProblemResponse = ReturnType<typeof problemContent>;
