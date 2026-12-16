// Tests wrap `createRoute` to check every error answer is documented: see test-utils/undocumented-setup.ts.
import { createRoute, OpenAPIHono, type RouteConfig, type z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { methodNotAllowed } from "hono/method-not-allowed";
import { QueryTimeoutError, UnavailableError } from "#errors.ts";
import { bodyDecompression } from "#http/middleware/decompression.ts";
import { requestLogger, type LoggerEnv } from "#http/middleware/logger.ts";
import { stallTimeout } from "#http/middleware/stall-timeout.ts";
import type { Logger } from "#logger.ts";
import type { Milliseconds } from "#types.ts";
import {
  createValidationProblemResponse,
  errorHandler,
  errorNormalizer,
  methodNotAllowedHandler,
  notFoundHandler,
  RETRY_AFTER_SECONDS,
} from "./error.ts";
import { problemContent } from "./openapi/content.ts";
import type { Secured } from "./openapi/security.ts";
import type { Tag } from "./openapi/tags.ts";

/**
 * Use for every router: a plain `Hono` drops its routes from the OpenAPI document.
 * The hook returns its 400; a throw would turn it into a 499 for an aborted request.
 */
export function createRouter() {
  return new OpenAPIHono<LoggerEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return createValidationProblemResponse(c, result.error.issues);
      }
      return undefined;
    },
  });
}

/**
 * The body size limit the original vJSON server enforced.
 * On 413 an uploader should halve its batch and retry.
 */
const MAX_BODY_SIZE = 1024 * 1024; // 1 MiB, inclusive

/** Stated once: the middleware answers with it, the document publishes it. */
const BODY_LIMIT_DETAIL = `Body exceeds the ${MAX_BODY_SIZE} byte limit`;

/**
 * A client that stops reading a response is dropped after about twice this, freeing what streams
 * it. Well under storage's idle-transaction limit, so a stalled export ends here first.
 */
const STALL_TIMEOUT = 15_000 as Milliseconds;

export type AppOptions = {
  /** Tests shorten it. */
  stallTimeout?: Milliseconds;
};

/**
 * Shared harness for the real app and route test apps, so none forgets the error and not-found
 * handlers, the 405 or the logger. The handlers are read at dispatch time, so routes added after
 * this call are covered.
 *
 * Middleware order matters:
 * - Normalizer inside the logger, so `onError` has answered a throw before the line is written.
 * - 405 acts after `next()`, so a body's 413 or 415 wins.
 * - Body limits before every route's auth, so an oversized body is refused before a key is read,
 *   and inside the logger, so the refusal still gets a line. The first bounds the wire bytes (with
 *   `Content-Length`, only the header; Node reads no more than it declares), the second the
 *   decompressed bytes.
 * - Decompression before auth too, so an unkeyed caller can make the server inflate about
 *   `MAX_BODY_SIZE`, no more.
 * - Stall timeout first, so it starts only after every other middleware has finished.
 */
export function createBaseApp(logger: Logger, options: AppOptions = {}) {
  const bodySizeLimit = bodyLimit({
    maxSize: MAX_BODY_SIZE,
    onError: () => {
      throw new HTTPException(413, { message: BODY_LIMIT_DETAIL });
    },
  });
  const app = createRouter();
  return app
    .onError(errorHandler)
    .notFound(notFoundHandler)
    .use(stallTimeout(options.stallTimeout ?? STALL_TIMEOUT))
    .use(requestLogger(logger))
    .use(errorNormalizer)
    .use(methodNotAllowed({ app, onMethodNotAllowed: methodNotAllowedHandler }))
    .use(bodySizeLimit)
    .use(bodyDecompression)
    .use(bodySizeLimit);
}

type RequestConfig = NonNullable<RouteConfig["request"]>;

/** The operation key of the MCP tool settings; OpenAPI allows only `x-` keys there. */
export const MCP_TOOL = "x-mcp";

export type McpToolAnnotations = {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
};

/** The only request body the runtime validates: JSON, never optional. */
type JsonBody = {
  description?: string;
  content: { "application/json": { schema: z.ZodType } };
  // Without it, a request with no Content-Type skips validation.
  required: true;
};

/** Documented only: the library validates no text body and gates no Content-Type for it. */
type TextBody = {
  description?: string;
  content: { "text/plain": { schema: z.ZodString } };
  // Never required: the runtime reads an absent body as the empty text.
  required?: never;
};

/**
 * The config of a documented operation: `tags` narrowed from the library's bare `string[]` to the
 * declared tag names, `security` refused so only the auth contract can state it, and the body
 * constrained to the one shape the runtime enforces.
 */
type OperationConfig = Omit<RouteConfig, "middleware" | "security" | "tags" | "request"> & {
  // Mutable, not `readonly`: `const R` would then infer a readonly tuple, which `string[]` refuses.
  tags?: Tag[];
  // `never`, not omitted: `const R` absorbs an extra property instead of refusing it.
  security?: never;
  request?: Omit<RequestConfig, "body"> & { body?: JsonBody | TextBody };
  /** Exposes the operation as an MCP tool. */
  [MCP_TOOL]?: McpToolAnnotations;
};

/** The request parts the library validates, and how the 400 description names them. */
const VALIDATED_PARTS = {
  params: "path parameters",
  query: "query",
  headers: "headers",
  cookies: "cookies",
  body: "body",
} as const satisfies Record<keyof RequestConfig, string>;

const BODY_PROBLEMS = {
  413: problemContent(
    413,
    `The body is larger than ${MAX_BODY_SIZE} bytes, as sent or after decompression. The server changed nothing.`,
    {
      "too-large": { detail: BODY_LIMIT_DETAIL },
    },
  ),
  415: problemContent(415, "The Content-Type or Content-Encoding is not supported."),
};

export const RETRY_AFTER_HEADER = {
  "Retry-After": {
    description: "Seconds to wait before you send the request again.",
    schema: { type: "integer" as const, example: Number(RETRY_AFTER_SECONDS) },
  },
};

/** Every authenticated operation reads its token from storage, so each can answer it. */
const UNAVAILABLE_PROBLEM = {
  ...problemContent(503, "The server cannot read or write data now. It changed nothing.", {
    default: { detail: new UnavailableError().message },
  }),
  headers: RETRY_AFTER_HEADER,
};

/** Answered by every route that caps its query at `timeout`. */
export function timeoutProblem(timeout: Milliseconds) {
  return problemContent(504, "The query took too long.", {
    default: { detail: new QueryTimeoutError(timeout).message },
  });
}

/**
 * Documents the 400/413/415 the runtime answers for `request`: 400 from `defaultHook`, 413 from
 * the body limits, 415 from the library's media-type gate or the decompression.
 */
function deriveProblemResponses({ request }: Pick<OperationConfig, "request">) {
  const validated = Object.entries(VALIDATED_PARTS)
    .filter(([part]) => request?.[part as keyof RequestConfig] !== undefined)
    .map(([, label]) => label);
  // en-GB, as "en" adds a serial comma: "a, b or c".
  const parts = new Intl.ListFormat("en-GB", { type: "disjunction" }).format(validated);
  return {
    ...(validated.length > 0 && {
      400: problemContent(400, `Schema violation in the ${parts}.`),
    }),
    ...(request?.body !== undefined && BODY_PROBLEMS),
  };
}

/**
 * Every documented operation: the auth contract folded in whole, and the problem entries derived
 * from the request schemas, so enforcement, document and runtime cannot drift apart. Explicit
 * `responses` entries win over derived and folded ones.
 */
export function createOperation<S extends 401 | 403, const R extends OperationConfig>(
  auth: Secured<S>,
  config: R,
) {
  return createRoute({
    ...config,
    middleware: auth.middleware,
    security: auth.security,
    // Declared as the caller's own map: TS buries `R["responses"]` under a generic spread, which
    // silently disables the library's status and body checks on the handler. The folded and
    // derived entries are answered by the middleware and the hook, never returned by a handler,
    // so leaving them out of the type costs no check — they are real at runtime for the document.
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- the cast steers inference
    responses: {
      ...auth.problems,
      503: UNAVAILABLE_PROBLEM,
      ...deriveProblemResponses(config),
      ...config.responses,
    } as R["responses"],
  });
}

/**
 * `createOperation` minus the auth contract, which `security?: never` keeps it from faking.
 * Grep for this name to list the unauthenticated surface.
 */
export function createPublicOperation<
  const R extends OperationConfig & Pick<RouteConfig, "middleware">,
>(config: R) {
  return createRoute({
    ...config,
    // Declared for the same reason as in `createOperation` above.
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- the cast steers inference
    responses: { ...deriveProblemResponses(config), ...config.responses } as R["responses"],
  });
}
