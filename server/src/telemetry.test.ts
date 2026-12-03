import { context, propagation, trace } from "@opentelemetry/api";
import pino from "pino";
import { expect, test } from "vitest";
import { startTracing } from "./telemetry.ts";

test("tracing off still mints valid, unsampled ids and continues a traceparent", async () => {
  const sdk = startTracing({ exporter: "none", logger: pino({ level: "silent" }) });
  const tracer = trace.getTracer("test");
  const span = tracer.startSpan("op");
  span.end();
  expect(trace.isSpanContextValid(span.spanContext())).toBe(true);
  expect(span.spanContext().traceFlags).toBe(0);
  expect(span.isRecording()).toBe(false);

  const traceId = "0af7651916cd43dd8448eb211c80319c";
  const parent = propagation.extract(context.active(), {
    traceparent: `00-${traceId}-b7ad6b7169203331-01`,
  });
  expect(tracer.startSpan("child", {}, parent).spanContext().traceId).toBe(traceId);
  await sdk.shutdown();
});
