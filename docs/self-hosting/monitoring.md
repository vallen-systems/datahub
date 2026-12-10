# Monitoring

Run the commands on the DataHub host, in the folder with [`compose.yaml`](./install.md).

## Health

- `docker compose ps`: db, server and grafana are `healthy`.
- `curl http://localhost:8000/health`: [server health](/api/getHealth).
- `curl http://localhost:3000/api/health`: [grafana health](https://grafana.com/docs/grafana/latest/developers/http_api/other/#health-api).

There is no metrics endpoint.

## Logs

```bash
docker compose logs -f server
```

The server writes one JSON line per request: method, path (without query string), status, duration, trace and span ID, token name, and details such as the database and table. On `5xx` and unexpected errors, also the error (`err`). At `DATAHUB_LOG_LEVEL=debug`, also request bodies, up to 10,000 characters.

Postgres logs statements that take 5 s or longer, with their parameters: `docker compose logs db | grep duration:`.

Docker doesn't rotate logs by default. Cap them on the host, e.g. `"log-driver": "local"` in `daemon.json` (applies to containers created afterwards).

## Tracing

Off by default. When on, the server traces every request, with a span per database query. A caller that sends a W3C `traceparent`, like Grafana, continues its own trace: a panel query is one trace from Grafana to Postgres.

Export to a collector (e.g. Grafana Alloy) that forwards to your trace backend (e.g. Tempo) with TLS and auth. Run it on the same host or a trusted network: Grafana exports gRPC without auth, plaintext unless you set `GF_TRACING_OPENTELEMETRY_OTLP_INSECURE: "false"` (TLS with the system CAs). In `compose.override.yaml`:

```yaml
services:
  server:
    environment:
      OTEL_TRACES_EXPORTER: otlp
      OTEL_EXPORTER_OTLP_ENDPOINT: http://<collector>:4318
  grafana:
    environment:
      GF_TRACING_OPENTELEMETRY_OTLP_ADDRESS: <collector>:4317
```

Without the `grafana` part, traces start at the server.

### Options and sampling

The server reads the standard [`OTEL_*` variables](https://opentelemetry.io/docs/languages/sdk-configuration/). `OTEL_TRACES_EXPORTER` is `none` (default), `otlp` (over HTTP, or gRPC with `OTEL_EXPORTER_OTLP_PROTOCOL=grpc`) or `console`. To turn tracing off, use `none`, not `OTEL_SDK_DISABLED`, which also drops the trace ids from the logs.

- **Volume:** each write is its own trace of about 9 spans. `OTEL_TRACES_SAMPLER=parentbased_traceidratio` with `OTEL_TRACES_SAMPLER_ARG=0.1` keeps 10 % of them and every trace Grafana starts. To keep all error traces, tail-sample at the collector. Spans the export can't keep up with are dropped; requests never wait for it.
- **Trust:** a client's `traceparent` sets its trace id and can force sampling.
- **Logs:** in Grafana's Loki data source, add a derived field matching `"trace_id":"(\w+)"` that links to the Tempo data source.
