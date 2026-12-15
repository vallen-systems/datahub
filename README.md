<div align="center">
  <img src="docs/images/mascot.svg" alt="Chubby Hubby, the DataHub mascot" height="220">
  <h1>Vallen DataHub</h1>
  <p>
    <b>One place for all your measurement data.</b><br>
    Collect acoustic emission and other sensor data. Live Grafana dashboards and alerts without SQL.
  </p>
  <a href="https://github.com/vallen-systems/datahub/actions/workflows/ci.yml"><img src="https://github.com/vallen-systems/datahub/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://grafana.com/oss/grafana/"><img src="https://img.shields.io/badge/Grafana-%E2%89%A513.3-F46800?logo=grafana&logoColor=white" alt="Grafana ≥13.3"></a>
  <a href="https://github.com/orgs/vallen-systems/packages?repo_name=datahub"><img src="https://img.shields.io/badge/images-ghcr.io-2496ED?logo=docker&logoColor=white" alt="Container images on ghcr.io"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-blue" alt="License: AGPL-3.0-only"></a>
</div>

## Features

<p align="center"><img src="docs/images/architecture.svg" alt="Architecture diagram"></p>

- **Ingest:** InfluxDB line protocol (inferred schema) or vJSON (declared schema with metadata)
- **Storage:** TimescaleDB hypertables, columnstore compression
- **Query:** server-side aggregation, raw CSV/JSON export
- **Grafana:** plugin with data source, panels and admin pages
- **Auth:** scoped bearer tokens per client
- **MCP:** API operations as tools, scoped by the agent's token
- **Deployment:** Docker Compose, multi-arch images
- **Observability:** OpenTelemetry tracing

## Documentation

Full docs at **[datahub.vallen.de](https://datahub.vallen.de)**:

- [Getting started](https://datahub.vallen.de/getting-started): install, write your first data, see it in Grafana
- [Guides](https://datahub.vallen.de/guides/write/): writing, querying in Grafana, alerts, export, MCP
- [Self-hosting](https://datahub.vallen.de/self-hosting/install): install, configuration, security, backup, upgrades
- [API reference](https://datahub.vallen.de/api/): also served by a running server at `/docs` and `/openapi.json`

## Development

Requires Node.js 26+, pnpm, Go and Docker.

```bash
# Install dependencies
pnpm --dir ./server install
pnpm --dir ./grafana install
pnpm --dir ./docs install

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

# Run docs site dev server
pnpm --dir ./docs run dev
```

### Bumping Grafana

1. Read the [upgrade notes](https://grafana.com/docs/grafana/latest/upgrade-guide/) and [plugin migration guides](https://grafana.com/developers/plugin-tools/migration-guides/update-from-grafana-versions) for every minor version up to the target.
2. Bump the version in:
   - `compose.yaml`: `grafana/grafana` image
   - `grafana/.env.example` and your `grafana/.env`: `GRAFANA_VERSION`
   - `grafana/src/**/plugin.json`: `grafanaDependency`
   - `README.md`: Grafana badge
3. Run the E2E tests, then `e2e:down` (older Grafana can't use the migrated volume).

### Bumping TimescaleDB or PostgreSQL

1. Check the [support matrix](https://www.tigerdata.com/docs/deploy/self-hosted/upgrades/upgrade-pg).
2. Bump `db.image` in `compose.yaml`.

Never change the TimescaleDB version and the `-pgN` suffix in the same release: a PostgreSQL upgrade restores a dump, which needs matching TimescaleDB versions. If the current TimescaleDB version has no tag for the target PostgreSQL major, release a TimescaleDB bump first.

## License

Vallen DataHub is licensed under [AGPL-3.0-only](LICENSE). If you run a modified version for users over a network, you must offer them its source (AGPL §13).

The stack runs third-party software under its own licenses:

- [TimescaleDB](https://github.com/timescale/timescaledb) Community Edition, [Timescale License](https://github.com/timescale/timescaledb/blob/main/tsl/LICENSE-TIMESCALE). Required: the schema uses the columnstore, which the Apache-2.0 (`-oss`) build lacks.
- [Grafana OSS](https://github.com/grafana/grafana), AGPL-3.0-only.
- [PostgreSQL](https://www.postgresql.org/about/licence/), PostgreSQL License.

Notices for third-party code bundled in the Grafana plugin are in its build output, `THIRD_PARTY_NOTICES.txt`.

Grafana, TimescaleDB and PostgreSQL are trademarks of their respective owners.
