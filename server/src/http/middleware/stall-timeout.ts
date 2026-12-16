import type { HttpBindings } from "@hono/node-server";
import type { MiddlewareHandler } from "hono";
import { addLogFields } from "#http/middleware/logger.ts";
import type { Milliseconds } from "#types.ts";

/**
 * Drops the socket once bytes sit unsent for `duration`: the client stopped reading. That cancels a
 * streamed body, freeing what produces it, and logs the drop as `stalled`. A body waiting on its
 * producer leaves nothing unsent, so it never trips. Node forgives one period while part of a write
 * goes out, so the drop lands about two `duration`s after the last progress, and a single write must
 * go out within that. A pipelined request inherits the timeout and is dropped unlogged; Node's
 * keep-alive timeout takes over otherwise.
 */
export function stallTimeout(
  duration: Milliseconds,
): MiddlewareHandler<{ Bindings: Partial<HttpBindings> }> {
  return async (c, next) => {
    await next();
    const outgoing = c.env?.outgoing;
    if (!outgoing) return;
    // Node rearms it on the next write.
    outgoing.setTimeout(duration, () => {
      if (outgoing.writableLength === 0) return;
      addLogFields(c, { stalled: true });
      outgoing.destroy();
    });
  };
}
