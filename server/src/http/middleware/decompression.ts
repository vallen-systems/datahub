import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";

/** Swaps the body for its decompressed stream; a body limit after it counts the decompressed bytes. */
export const bodyDecompression: MiddlewareHandler = async (c, next) => {
  const raw = c.req.raw;
  const encoding = raw.headers.get("Content-Encoding")?.trim().toLowerCase();
  if (!raw.body || !encoding || encoding === "identity") return next();
  if (encoding !== "gzip" && encoding !== "deflate") {
    throw new HTTPException(415, { message: `Unsupported Content-Encoding "${encoding}"` });
  }
  const reader = raw.body.pipeThrough(new DecompressionStream(encoding)).getReader();
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (err) {
        // zlib fails with a TypeError; anything else, such as a client disconnect, passes through.
        controller.error(
          err instanceof TypeError
            ? new HTTPException(400, { message: `Body is not valid ${encoding}` })
            : err,
        );
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
  const headers = new Headers(raw.headers);
  headers.delete("Content-Encoding");
  headers.delete("Content-Length");
  // `duplex` is required by Node's Request but missing from the DOM lib's RequestInit.
  c.req.raw = new Request(raw, { body, headers, duplex: "half" } as RequestInit);
  return next();
};
