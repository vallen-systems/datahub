# Vallen DataHub

<p align="center">
  <img src="assets/mascot.png" alt="Mascot" width="500"><br>
  <em>Chubby Hubby</em>
</p>

Vallen DataHub is a time series server with tight [Grafana](https://grafana.com/oss/grafana/) integration.

- **The server** receives data over HTTP via vJSON or [InfluxDB line protocol](https://docs.influxdata.com/influxdb/v2/reference/syntax/line-protocol/), stores it in TimescaleDB, and serves it via REST API and MCP.
- **The Grafana plugin** queries, charts, and alerts on it, and manages databases and tokens.

## Quickstart

```bash
cp .env.example .env   # then set DATAHUB_TOKEN to the output of: openssl rand -base64 32
docker compose up -d
```

Then open http://localhost:3000 (Grafana; `admin`/`admin`). For production, follow [docs/deploy.md](docs/deploy.md).

## Architecture

![Architecture](docs/architecture.svg)

## Data Model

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

| Vallen DataHub | Grafana | vJSON |
|---------|---------|-------|
| Database | Picked per query | Upload client |
| Table | — | VirtualChannel |
| Attribute | — | Attribute |
| Column | Field (unit, description in its config) | `ID` or `fn(ID)` in a VirtualChannel |
| Tag set | Labels | — |
| Series | DataFrame (`table` format: one wide frame) | — |

### Storage

Data is stored in TimescaleDB in narrow format (one value per row per series). A series is the pair `(column, tag set)`; `data` is keyed and segmented by it (`segmentby = 'column_id, tag_set_id'`) for optimal compression ratios. A chunk covers a day and compresses a day after it closes. That window is deliberately narrow — rowstore is ~9x the columnstore footprint and deletes are charged per uncompressed row — at the price of backfill: a write into a compressed chunk decompresses it.

**Requires TimescaleDB 2.29 or newer.** Resetting or deleting a database or a table (`/upload/vjson/v1/dev/*`, `DELETE /v1/databases/{database}`, `DELETE /v1/databases/{database}/tables/{table}`) deletes by `column_id`, a segment key, as a bind parameter, so whole compressed batches are dropped rather than decompressed. Older versions don't filter batches by bind parameters ([timescale/timescaledb#9916](https://github.com/timescale/timescaledb/issues/9916)) and decompress instead, failing at the 100k `max_tuples_decompressed_per_dml_transaction` ceiling.

### Limitations

- **Strings only as tags.** Field types are numeric (`int16`, `uint16`, `int32`, `uint32`, `int64`, `uint64`, `float32`, `float64`) or `bool`. Strings exist only as tag values; string-valued measurements are not supported.
- **Numeric precision.** All field values are stored as PostgreSQL `FLOAT8` (IEEE 754 double-precision), `bool` as 0/1. Integer types up to `int32`/`uint32` are represented exactly. `int64`/`uint64` values above 2^53 will lose precision due to the 53-bit mantissa.
- **Timestamp precision.** Timestamps are stored as PostgreSQL `timestamptz`, which resolves to microseconds. vJSON truncates finer [RFC 3339](https://www.rfc-editor.org/rfc/rfc3339#section-5.6) strings to microseconds; line protocol floors nanoseconds to microseconds.

## Development

Requires Node.js 26+, pnpm.

```bash
# Install dependencies
pnpm --dir ./server install
pnpm --dir ./grafana install

# Run local TimescaleDB
cp .env.example .env   # first time; set DATAHUB_TOKEN
docker compose up db -d

# Run server in dev mode
cp server/.env.example server/.env   # first time; set DATAHUB_TOKEN
pnpm --dir ./server exec dbmate up
pnpm --dir ./server run dev

# Run Grafana dev server (detached) with plugin and hot-reloading
cp grafana/.env.example grafana/.env   # first time; set DATAHUB_URL
pnpm --dir ./grafana run server -d
pnpm --dir ./grafana run dev

# E2E tests on an isolated root stack; needs Compose >= 2.24.4
pnpm --dir ./grafana run e2e        # build and start the stack, then run the tests
pnpm --dir ./grafana run e2e:up     # only build and start the stack
pnpm --dir ./grafana run e2e:down   # remove the stack, its volumes and built images

# Full stack with server and plugin built from source
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

### Bumping Grafana

1. Read the [upgrade notes](https://grafana.com/docs/grafana/latest/upgrade-guide/) for every minor version up to the target and the [plugin migration guides](https://grafana.com/developers/plugin-tools/migration-guides/update-from-grafana-versions).
2. Bump the `grafana/grafana` image in [compose.yaml](compose.yaml), `GRAFANA_VERSION` in [grafana/.env.example](grafana/.env.example) and your own `grafana/.env`, and `grafanaDependency` in each `plugin.json` under [grafana/src](grafana/src).
3. Run the E2E tests, then `e2e:down` (older Grafana can't use the migrated volume).

### Bumping TimescaleDB or PostgreSQL

Check the [support matrix](https://www.tigerdata.com/docs/deploy/self-hosted/upgrades/upgrade-pg) and bump `db.image` in [compose.yaml](compose.yaml). Never change the TimescaleDB version and the `-pgN` suffix in the same release: a PostgreSQL upgrade restores a dump, which requires matching TimescaleDB versions. If the current TimescaleDB version has no tag for the target PostgreSQL major, release a TimescaleDB bump first.

## Documentation

Guides are in [docs/](docs/). The server serves its API reference at `/docs` and `/openapi.json`; the same document is committed as [server/openapi.json](server/openapi.json).

## License

Vallen DataHub is licensed under [AGPL-3.0-only](LICENSE); the source is at <https://github.com/vallen-systems/datahub>. If you run a modified version for users over a network, you must offer them its source (AGPL §13).

The stack runs third-party software under its own licenses:

- [TimescaleDB](https://github.com/timescale/timescaledb) Community Edition, [Timescale License](https://github.com/timescale/timescaledb/blob/main/tsl/LICENSE-TIMESCALE). Required: the schema uses the columnstore, which the Apache-2.0 (`-oss`) build lacks.
- [Grafana OSS](https://github.com/grafana/grafana), AGPL-3.0-only.
- [PostgreSQL](https://www.postgresql.org/about/licence/), PostgreSQL License.

Notices for third-party code bundled in the Grafana plugin are in its build output, `THIRD_PARTY_NOTICES.txt`.

Grafana, TimescaleDB and PostgreSQL are trademarks of their respective owners.
