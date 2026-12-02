import { diag, DiagLogLevel, type DiagLogger } from "@opentelemetry/api";
import { defaultResource, resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { AlwaysOffSampler, NoopSpanProcessor, type SpanProcessor } from "@opentelemetry/sdk-trace";
import type { Logger } from "#logger.ts";
import { subscribeQuerySpans } from "#storage/telemetry.ts";
import pkg from "../package.json" with { type: "json" };

type TracesExporter = "none" | "otlp" | "console";

function pinoDiag(logger: Logger): DiagLogger {
  const log =
    (level: "error" | "warn" | "info" | "debug" | "trace") =>
    (message: string, ...args: unknown[]) =>
      logger[level](args.length > 0 ? { args } : {}, message);
  return {
    error: log("error"),
    warn: log("warn"),
    info: log("info"),
    debug: log("debug"),
    verbose: log("trace"),
  };
}

/**
 * Off (`none`, no `spanProcessors`) still mints valid, unsampled ids. Otherwise NodeSDK builds the
 * exporter, batching and sampler from `OTEL_*`. Never with `OTEL_SDK_DISABLED`: it zeroes the ids.
 */
export function startTracing(
  { exporter, logger }: { exporter: TracesExporter; logger: Logger },
  { spanProcessors }: { spanProcessors?: SpanProcessor[] } = {},
): NodeSDK {
  // Before the constructor: NodeSDK warns during `start()`.
  diag.setLogger(pinoDiag(logger), DiagLogLevel.WARN);
  const common = {
    resource: defaultResource().merge(
      resourceFromAttributes({ "service.name": "datahub", "service.version": pkg.version }),
    ),
    spanLimits: { attributeValueLengthLimit: 4096 },
    // Empty, so NodeSDK never falls back to exporting metrics or logs to localhost.
    metricReaders: [],
    logRecordProcessors: [],
    instrumentations: [],
  };
  const off = !spanProcessors && exporter === "none";
  const sdk = new NodeSDK({
    ...common,
    ...(spanProcessors && { spanProcessors }),
    ...(off && { spanProcessors: [new NoopSpanProcessor()], sampler: new AlwaysOffSampler() }),
  });
  sdk.start();
  // postgres.js builds trace data only while subscribed.
  if (!off) subscribeQuerySpans();
  return sdk;
}
