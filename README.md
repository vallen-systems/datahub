# Vallen DataHub

<p align="center">
  <img src="docs/images/mascot.png" alt="Chubby Hubby mascot" width="400"><br>
</p>

Vallen DataHub is a time series server with tight [Grafana](https://grafana.com/oss/grafana/) integration.

- **The server** receives data over HTTP via vJSON or [InfluxDB line protocol](https://docs.influxdata.com/influxdb/v2/reference/syntax/line-protocol/), stores it in TimescaleDB, and serves it via REST API and MCP.
- **The Grafana plugin** adds a data source for dashboards and alerts, and admin pages for databases and tokens.

<p align="center">
  <img src="docs/images/architecture.svg" alt="Architecture">
</p>

To install the stack, send your first data and see it in Grafana, follow [Getting started](docs/getting-started.md).

## Development

Requires Node.js 26+, pnpm.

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
```

### Bumping Grafana

1. Read the [upgrade notes](https://grafana.com/docs/grafana/latest/upgrade-guide/) for every minor version up to the target and the [plugin migration guides](https://grafana.com/developers/plugin-tools/migration-guides/update-from-grafana-versions).
2. Bump the `grafana/grafana` image in [compose.yaml](compose.yaml), `GRAFANA_VERSION` in [grafana/.env.example](grafana/.env.example) and your own `grafana/.env`, and `grafanaDependency` in each `plugin.json` under [grafana/src](grafana/src).
3. Run the E2E tests, then `e2e:down` (older Grafana can't use the migrated volume).

### Bumping TimescaleDB or PostgreSQL

Check the [support matrix](https://www.tigerdata.com/docs/deploy/self-hosted/upgrades/upgrade-pg) and bump `db.image` in [compose.yaml](compose.yaml). Never change the TimescaleDB version and the `-pgN` suffix in the same release: a PostgreSQL upgrade restores a dump, which requires matching TimescaleDB versions. If the current TimescaleDB version has no tag for the target PostgreSQL major, release a TimescaleDB bump first.

## Documentation

Guides are in [docs/](docs/), which also holds the [VitePress](https://vitepress.dev/) website: run `pnpm run dev` or `pnpm run build` there. The server serves its API reference at `/docs` and `/openapi.json`; the same document is committed as [server/openapi.json](server/openapi.json).

## License

Vallen DataHub is licensed under [AGPL-3.0-only](LICENSE); the source is at <https://github.com/vallen-systems/datahub>. If you run a modified version for users over a network, you must offer them its source (AGPL §13).

The stack runs third-party software under its own licenses:

- [TimescaleDB](https://github.com/timescale/timescaledb) Community Edition, [Timescale License](https://github.com/timescale/timescaledb/blob/main/tsl/LICENSE-TIMESCALE). Required: the schema uses the columnstore, which the Apache-2.0 (`-oss`) build lacks.
- [Grafana OSS](https://github.com/grafana/grafana), AGPL-3.0-only.
- [PostgreSQL](https://www.postgresql.org/about/licence/), PostgreSQL License.

Notices for third-party code bundled in the Grafana plugin are in its build output, `THIRD_PARTY_NOTICES.txt`.

Grafana, TimescaleDB and PostgreSQL are trademarks of their respective owners.
