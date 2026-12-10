# Vallen DataHub server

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

## Data model

The data model is designed around two requirements: compatibility with the vJSON v1 upload API and natural mapping to [Grafana DataFrames](https://grafana.com/developers/plugin-tools/key-concepts/data-frames).

### Entities

- **Database** — an isolated scope owning its own tables, attributes, and data. Upload clients write into a database with a token naming it; several tokens may share one.
- **Table** — a persistent, time-aligned collection of columns that continuously receives data.
- **Column** — named by whoever declares it and unique within its table. Owns its kind (field or tag), type, optional unit and description, and the pre-aggregation the client applied. Declaration order fixes the column order of upload rows.
- **Attribute** — the vJSON vocabulary a column is declared from: name, data type, physical unit, description, display properties. Shared across the tables of a database; type, unit and description are copied onto the column once, when it is declared.
- **Tag** — a column whose string values identify a series (which sensor, which channel) rather than carry data.
- **Tag set** — the key-value map of tag columns one series carries; `{}` is the tagless set.
- **Series** — the values one field column of one table holds for one tag set, identified by database, table, column and tag set.
- **Data** — time-value pairs stored per series in TimescaleDB narrow format.

### Mapping

| Vallen DataHub | Grafana                                    | vJSON                                |
| -------------- | ------------------------------------------ | ------------------------------------ |
| Database       | Picked per query                           | Upload client                        |
| Table          | —                                          | VirtualChannel                       |
| Attribute      | —                                          | Attribute                            |
| Column         | Field (unit, description in its config)    | `ID` or `fn(ID)` in a VirtualChannel |
| Tag set        | Labels                                     | —                                    |
| Series         | DataFrame (`table` format: one wide frame) | —                                    |

### Storage

Data is stored in TimescaleDB in narrow format (one value per row per series). A series is the pair `(column, tag set)`; `data` is keyed and segmented by it (`segmentby = 'column_id, tag_set_id'`) for optimal compression ratios. A chunk covers a day and compresses a day after it closes. That window is deliberately narrow — rowstore is ~9x the columnstore footprint and deletes are charged per uncompressed row — at the price of backfill: a write into a compressed chunk decompresses it.

**Requires TimescaleDB 2.29 or newer.** Resetting or deleting a database or a table deletes by `column_id` (segment key) as a bind parameter, so whole compressed batches are dropped rather than decompressed. Older versions don't filter batches by bind parameters ([timescale/timescaledb#9916](https://github.com/timescale/timescaledb/issues/9916)) and decompress instead, failing at the 100k `max_tuples_decompressed_per_dml_transaction` ceiling.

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
