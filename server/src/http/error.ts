import type { Context, ErrorHandler, MiddlewareHandler, NotFoundHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { STATUS_CODES } from "node:http";
import { inspect } from "node:util";
import { z } from "zod";
import { UnavailableError } from "#errors.ts";
import type { Problem } from "./error.schema.ts";

// Non-standard (nginx) "Client Closed Request": the client disconnected before we responded.
export const CLIENT_CLOSED_REQUEST = 499 as ContentfulStatusCode;

// Reason phrases Node's `STATUS_CODES` either does not know or still spells the old way.
const CUSTOM_STATUS_CODES: Partial<Record<number, string>> = {
  [CLIENT_CLOSED_REQUEST]: "Client Closed Request",
  // Renamed from "Payload Too Large" by RFC 9110 §15.5.14
  // (https://www.rfc-editor.org/rfc/rfc9110#section-15.5.14).
  413: "Content Too Large",
  // Renamed from "Unprocessable Entity" by RFC 9110 §15.5.21
  // (https://www.rfc-editor.org/rfc/rfc9110#section-15.5.21).
  422: "Unprocessable Content",
};

// Attaching a body to these throws inside `onError`, which Hono does not catch: the adapter
// answers a bodyless 500 instead. `HTTPException.status` is typed `ContentfulStatusCode`, so
// this only backstops throws that bypass our types.
const NO_BODY_STATUSES = new Set([204, 205, 304]);

export const RETRY_AFTER_SECONDS = "5";

/** What a caller may state instead of letting it be derived. `message` never is: it mirrors the rest. */
export type ProblemOverrides = Partial<Omit<Problem, "status" | "message">>;

/** The one place the body is assembled, so the responses and their OpenAPI examples cannot drift. */
export function createProblem(
  status: ContentfulStatusCode,
  { title, detail, errors }: ProblemOverrides = {},
): Problem {
  const phrase = title ?? CUSTOM_STATUS_CODES[status] ?? STATUS_CODES[status] ?? "Error";
  return {
    status,
    title: phrase,
    ...(detail !== undefined && { detail }),
    ...(errors !== undefined && { errors }),
    message: detail ?? phrase,
  };
}

function createProblemResponse(
  c: Context,
  status: ContentfulStatusCode,
  detail?: string,
  errors?: Problem["errors"],
) {
  if (status === 503) c.header("Retry-After", RETRY_AFTER_SECONDS);
  return c.json(createProblem(status, { detail, errors }), status, {
    "Content-Type": "application/problem+json",
  });
}

/** Zod issues in the wire shape of `Problem.errors`. */
function toValidationIssues(issues: z.core.$ZodIssue[]): NonNullable<Problem["errors"]> {
  // Zod's own path renderer: brackets array indices, and unlike `join` survives symbol segments.
  return issues.map((i) => ({
    field: z.core.toDotPath(i.path),
    detail: i.message,
    code: i.code,
  }));
}

/** The 400 for a body that parsed but violates its schema, listing the offending fields. */
export function createValidationProblemResponse(c: Context, issues: z.core.$ZodIssue[]) {
  return createProblemResponse(c, 400, "Validation failed", toValidationIssues(issues));
}

/** Turns every thrown error into the one `Problem` body shape the whole API answers with. */
export const errorHandler: ErrorHandler = (err, c) => {
  // Client disconnected before we responded (refresh, navigation, timeout): not a server fault.
  // Centralized so no route special-cases it.
  if (c.req.raw.signal.aborted) {
    return createProblemResponse(c, CLIENT_CLOSED_REQUEST);
  }

  if (err instanceof HTTPException) {
    if (NO_BODY_STATUSES.has(err.status)) {
      return c.body(null, err.status);
    }
    return createProblemResponse(c, err.status, err.message || undefined);
  }

  if (err instanceof UnavailableError) return createProblemResponse(c, 503, err.message);

  return createProblemResponse(c, 500);
};

type ErrorClass = new (...args: never[]) => Error;

/** Maps `err` to an `HTTPException` by class; returns unmapped errors unchanged. */
export function asHttpError(
  err: unknown,
  statuses: Partial<Record<ContentfulStatusCode, ErrorClass[]>>,
): unknown {
  for (const [status, classes] of Object.entries(statuses)) {
    if ((classes ?? []).some((cls) => err instanceof cls)) {
      return new HTTPException(Number(status) as ContentfulStatusCode, {
        message: (err as Error).message,
        cause: err,
      });
    }
  }
  return err;
}

/** Same shape for an unmatched path, which Hono would otherwise answer in `text/plain`. */
export const notFoundHandler: NotFoundHandler = (c) => createProblemResponse(c, 404);

/** Same shape for a wrong method, which Hono would answer in `text/plain`. */
export const methodNotAllowedHandler = (c: Context, methods: string[]) => {
  c.header("Allow", methods.join(", "));
  return createProblemResponse(c, 405);
};

/** Hono hands only an `Error` to `onError` and lets the adapter answer the rest with a bare 500. */
export const errorNormalizer: MiddlewareHandler = async (_c, next) => {
  try {
    await next();
  } catch (e) {
    // `inspect`, not `String`: the value has to survive in the message. Pino's serializer reaches
    // `cause` only when it looks like an error, and `new Error` makes the property non-enumerable,
    // so a plain object put there is dropped from the line entirely.
    throw e instanceof Error ? e : new Error(`Non-Error thrown: ${inspect(e)}`, { cause: e });
  }
};
