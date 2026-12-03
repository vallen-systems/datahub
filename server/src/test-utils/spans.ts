import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import pino from "pino";
import { beforeEach } from "vitest";
import { startTracing } from "#telemetry.ts";

// Unisolated projects (storage, e2e) rerun this module per file, but the API keeps the first
// global registration, so the recorder must outlive the module.
const shared = globalThis as {
  spanRecorder?: { exporter: InMemorySpanExporter; processor: SimpleSpanProcessor };
};

/**
 * Records every span the process ends from now on; call at a test file's top level. Each test
 * starts with none. Filter by trace id: in-flight work of earlier tests may still end spans.
 */
export function recordSpans() {
  if (!shared.spanRecorder) {
    const exporter = new InMemorySpanExporter();
    const processor = new SimpleSpanProcessor({ exporter });
    startTracing(
      { exporter: "none", logger: pino({ level: "silent" }) },
      { spanProcessors: [processor] },
    );
    shared.spanRecorder = { exporter, processor };
  }
  const { exporter, processor } = shared.spanRecorder;
  beforeEach(() => exporter.reset());
  /** Ended spans, of `traceId` if given. Async: export waits for the detected resource. */
  return async (traceId?: string) => {
    await processor.forceFlush();
    return exporter
      .getFinishedSpans()
      .filter((span) => traceId === undefined || span.spanContext().traceId === traceId);
  };
}
