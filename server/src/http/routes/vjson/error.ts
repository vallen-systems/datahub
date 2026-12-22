import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import assert from "node:assert/strict";
import {
  ColumnLimitError,
  DuplicateColumnError,
  DuplicateTableError,
  DuplicateAttributeError,
  TableLimitError,
  UnknownTableError,
  UnknownAttributeError,
  UnknownDatabaseError,
} from "#errors.ts";
import type { ProblemOverrides } from "#http/error.ts";
import { problemContent } from "#http/openapi/content.ts";
import { MAX_COLUMNS, MAX_TABLES } from "#storage/index.ts";
import { NoSetupError, SetupExistsError, UnsupportedTypeError } from "./converters.ts";

type Problem = {
  status: ContentfulStatusCode;
  message: string;
};

/** The one wording table: an unnamed error is `undefined`. Every vJSON edge reads from here. */
export function vjsonProblem(err: unknown): Problem | undefined {
  if (err instanceof DuplicateAttributeError) {
    return { status: 409, message: `Duplicate attribute "${err.attribute}"` };
  }
  if (err instanceof DuplicateTableError) {
    return { status: 409, message: `Duplicate virtual channel "${err.table}"` };
  }
  if (err instanceof DuplicateColumnError) {
    return {
      status: 409,
      message: `Duplicate attribute "${err.column}" in virtual channel "${err.table}"`,
    };
  }
  if (err instanceof UnknownAttributeError) {
    return { status: 422, message: `Unknown attribute "${err.attribute}"` };
  }
  if (err instanceof UnknownTableError) {
    return { status: 422, message: `Unknown virtual channel "${err.table}"` };
  }
  if (err instanceof TableLimitError) {
    return {
      status: 422,
      message: `Database "${err.database}" would exceed its limit of ${err.max} virtual channels`,
    };
  }
  if (err instanceof ColumnLimitError) {
    return {
      status: 422,
      message: `Virtual channel "${err.table}" would exceed its limit of ${err.max} attributes`,
    };
  }
  // A requested database that does not exist, or the token's only one deleted mid-request.
  if (err instanceof UnknownDatabaseError) {
    return { status: 404, message: `Database "${err.database}" does not exist` };
  }
  if (err instanceof UnsupportedTypeError) {
    return { status: 422, message: err.message };
  }
  if (err instanceof SetupExistsError) {
    return { status: 409, message: "Setup already exists; extend it with commands" };
  }
  if (err instanceof NoSetupError) {
    return { status: 409, message: "No setup; create it before sending commands" };
  }
  return undefined;
}

/** Unrecognized errors come back untouched, so a call site is an unconditional `throw`. */
export function toHttpException(err: unknown): unknown {
  const problem = vjsonProblem(err);
  return problem ? new HTTPException(problem.status, { message: problem.message }) : err;
}

/**
 * One sample per documented problem, named as its OpenAPI example is. Kept beside the mapping
 * that words them, so two routes documenting the same problem cannot show different samples.
 */
const PROBLEM_SAMPLES = {
  "duplicate-attribute": new DuplicateAttributeError("DSET"),
  "duplicate-virtual-channel": new DuplicateTableError("hits"),
  "duplicate-virtual-channel-attribute": new DuplicateColumnError("hits", "DSET"),
  "unknown-attribute": new UnknownAttributeError("TEMP1"),
  "unknown-virtual-channel": new UnknownTableError("weather"),
  "virtual-channel-limit": new TableLimitError("plant-a", MAX_TABLES),
  "virtual-channel-attribute-limit": new ColumnLimitError("hits", MAX_COLUMNS),
  "unsupported-type": new UnsupportedTypeError("MyTime", "dateTime"),
  "setup-exists": new SetupExistsError(),
  "no-setup": new NoSetupError(),
  "unknown-database": new UnknownDatabaseError("plant-a"),
};

/**
 * The named examples of a `problemContent` entry, worded by the table above so a documented detail
 * cannot drift from the answered one. Route construction fails if a sample loses its branch.
 */
export function problemExamples(
  ...names: (keyof typeof PROBLEM_SAMPLES)[]
): Record<string, ProblemOverrides> {
  return Object.fromEntries(
    names.map((name) => {
      const problem = vjsonProblem(PROBLEM_SAMPLES[name]);
      assert(problem, `Unmapped problem "${name}"`);
      return [name, { detail: problem.message }];
    }),
  );
}

export const UNKNOWN_DATABASE = problemContent(
  404,
  "The database does not exist.",
  problemExamples("unknown-database"),
);
