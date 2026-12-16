import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, test, vi } from "vitest";
import { createBaseApp } from "#http/factory.ts";
import { captureLogger, listen } from "#http/test-utils/index.ts";
import type { Milliseconds } from "#types.ts";

const STALL_TIMEOUT = 200 as Milliseconds;
const CHUNK = new Uint8Array(64 * 1024);
const DROP_LOGGED = [{ level: "info", status: 499, stalled: true }];

/** Over a real socket: under `app.request` there is none to drop. */
async function serveApp(stallTimeout = STALL_TIMEOUT) {
  const { logger, lines } = captureLogger();
  const cancelled = Promise.withResolvers<void>();
  const app = createBaseApp(logger, { stallTimeout })
    .get("/big", (c) => c.body(new Uint8Array(64 * 1024 * 1024)))
    .get("/stream", (c) =>
      c.body(
        new ReadableStream<Uint8Array>({
          pull: (ctrl) => ctrl.enqueue(CHUNK),
          cancel: () => cancelled.resolve(),
        }),
      ),
    )
    // Waits longer than the timeout between chunks.
    .get("/trickle", (c) => {
      let sent = 0;
      return c.body(
        new ReadableStream<Uint8Array>({
          pull: async (ctrl) => {
            if (sent === 3) return ctrl.close();
            await sleep(2 * STALL_TIMEOUT);
            ctrl.enqueue(new TextEncoder().encode(String(sent++)));
          },
        }),
      );
    });
  return { ...(await listen(app.fetch)), cancelled: cancelled.promise, lines };
}

test("a body slower than the timeout between chunks arrives whole", async () => {
  await using server = await serveApp();
  const res = await fetch(`${server.origin}/trickle`);
  expect(await res.text()).toBe("012");
});

test("a reader that stops reading has its body cancelled, its socket dropped and the drop logged", async () => {
  await using server = await serveApp();
  const res = await fetch(`${server.origin}/stream`);
  await expect(server.cancelled).resolves.toBeUndefined();
  await expect(res.text()).rejects.toThrow();
  await vi.waitFor(() => expect(server.lines).toMatchObject(DROP_LOGGED));
});

// Windows loopback takes the whole body into its buffers.
test.skipIf(process.platform === "win32")(
  "a reader that never reads a one-write body has its socket dropped",
  async () => {
    await using server = await serveApp();
    const { port } = new URL(server.origin);
    const socket = connect(Number(port), "127.0.0.1", () =>
      socket.write("GET /big HTTP/1.1\r\nHost: x\r\n\r\n"),
    ).pause();
    await vi.waitFor(() => expect(server.lines).toMatchObject(DROP_LOGGED));
    socket.destroy();
  },
);

test("a reader slower than the timeout keeps its body", async () => {
  // Longer, so a busy event loop shared with the reader does not trip it.
  await using server = await serveApp(1_000 as Milliseconds);
  const res = await fetch(`${server.origin}/stream`);
  const total = 8 * 1024 * 1024;
  let received = 0;
  // 4 KB/ms: about two timeouts for the total. A dropped socket would throw here.
  for await (const chunk of res.body!) {
    received += chunk.length;
    if (received >= total) break;
    await sleep(chunk.length / 4_000);
  }
  expect(received).toBeGreaterThanOrEqual(total);
});
