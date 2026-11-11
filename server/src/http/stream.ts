import type { Milliseconds } from "#types.ts";

/** A chunk unread or not drained this long ends the read, freeing its connection and socket. */
const CLIENT_IDLE = 30_000 as Milliseconds;

/**
 * An encoder's chunks of `rows` as a body. Ending the body returns `rows` directly, which stops
 * after the batch in flight. Idle is time between pulls, not a slow chunk. An error cuts the body
 * short.
 */
export function streamChunks(
  rows: { return(): Promise<unknown> },
  chunks: AsyncIterator<string | Uint8Array>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let timer: NodeJS.Timeout | undefined;
  return new ReadableStream({
    async pull(ctrl) {
      clearTimeout(timer);
      const next = await chunks.next();
      if (next.done) return ctrl.close();
      ctrl.enqueue(typeof next.value === "string" ? encoder.encode(next.value) : next.value);
      timer = setTimeout(() => {
        // Error first: a pull after `return()` would see the rows end and close a truncated body.
        ctrl.error(new Error(`Client idle for ${CLIENT_IDLE} ms`));
        rows.return().catch(() => {});
      }, CLIENT_IDLE);
    },
    async cancel() {
      clearTimeout(timer);
      await rows.return();
    },
  });
}
