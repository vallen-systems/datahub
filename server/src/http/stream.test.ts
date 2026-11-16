import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ClientIdleError, streamChunks } from "./stream.ts";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const rowsOf = () => ({ return: vi.fn<() => Promise<void>>(async () => {}) });

async function* chunks(...values: string[]) {
  yield* values;
}

test.for([0, 1])("a client idle after %i reads ends the read", async (reads) => {
  const rows = rowsOf();
  const reader = streamChunks(rows, chunks("a", "b")).getReader();
  for (let i = 0; i < reads; i++) await reader.read();
  await vi.runAllTimersAsync();
  expect(rows.return).toHaveBeenCalled();
  await expect(reader.read()).rejects.toThrow(ClientIdleError);
});

test("a slow chunk is not idle", async () => {
  const rows = rowsOf();
  const never = { next: () => new Promise<never>(() => {}) };
  streamChunks(rows, never);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(rows.return).not.toHaveBeenCalled();
});

test("a drained body leaves no timer", async () => {
  const res = new Response(streamChunks(rowsOf(), chunks("a", "b")));
  expect(await res.text()).toBe("ab");
  expect(vi.getTimerCount()).toBe(0);
});

test("a cancelled body ends the read and leaves no timer", async () => {
  const rows = rowsOf();
  const reader = streamChunks(rows, chunks("a", "b")).getReader();
  await reader.read();
  await reader.cancel();
  expect(rows.return).toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
