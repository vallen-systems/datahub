# Vallen DataHub Server

[Hono](https://hono.dev/) HTTP server that ingests time-series data into TimescaleDB and serves it to Grafana.

Stack: Hono, Zod, postgres.js, Vitest with Testcontainers.

## Development

Requires Node.js 26+, pnpm and Docker (for Postgres and tests). There is no build step —
Node strips the types at load time, so `src/` is what runs in development and in production
alike. `tsc` is type-checking only (`noEmit`).

```bash
# Install dependencies
pnpm install

# Start TimescaleDB (from repo root; needs the root .env with DATAHUB_TOKEN)
docker compose up db -d

# Dev server with hot reload
cp .env.example .env   # first time; set DATAHUB_TOKEN
pnpm exec dbmate up   # first time and after each new migration
pnpm run dev

# Tests (spins up TimescaleDB via Testcontainers)
pnpm test

# Lint, format check, typecheck, test (fix with `pnpm run lint:fix`)
pnpm run check

# Regenerate openapi.json after changing the API (tests fail until you do)
pnpm run openapi
```

Traces: `OTEL_TRACES_EXPORTER=console` prints spans. To browse them, run `docker run -d -p 3001:3000 -p 4318:4318 grafana/otel-lgtm` and set `OTEL_TRACES_EXPORTER=otlp` and `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318`; Grafana is on port 3001. See [Tracing](../docs/deploy.md#tracing).

Configuration is read from `.env` (see [`.env.example`](./.env.example)). The API is served at `http://localhost:8000`, with its reference at `/docs`. See [`api.http`](api.http) for example requests.

## Conventions

### Schemas

Zod schemas live in `*.schema.ts` files co-located with their route module
(`query.ts` / `query.schema.ts`). Schema files may import zod and other schema files — never routes, storage, or middleware.

PascalCase with a `Schema` suffix; the inferred type drops it (`TokenSchema` → `Token`).

Name a schema after what it validates:

- `<Verb><Entity>RequestSchema` for requests, e.g. `UploadDataRequestSchema`
- `<Verb><Entity>ResponseSchema` for responses, e.g. `UploadDataResponseSchema`
- `<Verb><Entity>QuerySchema` for query strings, e.g. `ListTokensQuerySchema`
- `<Entity>ParamsSchema` for path params, e.g. `DatabaseParamsSchema`
- `<Entity>Schema` for everything else, e.g. `AttributeSchema`

Verbs are domain words (Create, List, Upload, Apply), not HTTP methods. If a request or response body
is just an entity, reuse the entity schema — `POST /v1/databases` returns `Database`, not a
`CreateDatabaseResponseSchema`.
