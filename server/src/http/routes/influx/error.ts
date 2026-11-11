import type { ErrorHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { STATUS_CODES } from "node:http";
import { UnavailableError, UnknownDatabaseError } from "#errors.ts";
import { errorHandler, RETRY_AFTER_SECONDS } from "#http/error.ts";

export type InfluxVersion = "v1" | "v2";

/** InfluxDB 2.x error codes by status; the rest are "internal error". */
const V2_CODES: Partial<Record<number, string>> = {
  400: "invalid",
  401: "unauthorized",
  403: "forbidden",
  404: "not found",
  503: "unavailable",
};

function toStatus(err: Error): { status: ContentfulStatusCode; message: string } {
  if (err instanceof HTTPException) {
    return { status: err.status, message: err.message || STATUS_CODES[err.status] || "error" };
  }
  // Only on a `"*"` token, which auth doesn't check against existing databases. Never "database
  // not found": Telegraf's v1 output answers it with CREATE DATABASE and a retry, forever.
  if (err instanceof UnknownDatabaseError) {
    return { status: 404, message: `unknown database "${err.database}"` };
  }
  if (err instanceof UnavailableError) return { status: 503, message: "temporarily unavailable" };
  return { status: 500, message: "internal error" };
}

/**
 * The router's errors in the body that version's clients parse: they read no problem documents.
 * The app-level body limit (413) and decompression (415) precede it and answer problem documents.
 */
export function influxErrorHandler(version: InfluxVersion): ErrorHandler {
  return (err, c) => {
    // The client is gone: the app's handler answers it as for every other route.
    if (c.req.raw.signal.aborted) return errorHandler(err, c);
    const { status, message } = toStatus(err);
    if (status === 503) c.header("Retry-After", RETRY_AFTER_SECONDS);
    const body =
      version === "v1"
        ? { error: message }
        : { code: V2_CODES[status] ?? "internal error", message };
    return c.json(body, status);
  };
}
