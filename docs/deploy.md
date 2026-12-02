# Deploy

Run commands from the repo root. Volume names assume the project name `datahub`, which is the checkout directory's name (check with `docker volume ls`). `<release>` is a git tag or `origin/main`.

## Install

Requires Docker with Compose >= 2.24.4 and ~4 GB RAM (the db settings in `compose.yaml` assume it).

```bash
git clone https://github.com/vallen-systems/datahub.git datahub && cd datahub
git checkout <release>
cp .env.example .env
```

Before the first `docker compose up`, set:

- `.env`:
  - `DATAHUB_TOKEN`: a random value of at least 32 characters, e.g. from `openssl rand -base64 32`.
  - `POSTGRES_PASSWORD`: a random value without URL special characters, e.g. from `openssl rand -hex 32`. It applies only when the db is first created.
- `compose.override.yaml` (create it; it is untracked, so updates keep it): Grafana's secret key, admin password and public URL (see [Hardening](#hardening)):
  ```yaml
  services:
    grafana:
      environment:
        GF_SECURITY_SECRET_KEY: "<openssl rand -base64 32>"
        GF_SECURITY_ADMIN_PASSWORD: "<password>"
        GF_SERVER_ROOT_URL: "https://example.com"
  ```

Then `docker compose up -d`.

Services:
- **server**: Hono app on port 8000
- **db**: TimescaleDB on port 5432
- **grafana**: Grafana on port 3000
- **grafana-plugin**: copies the Grafana plugin into a volume, then exits
- **migrate**: applies dbmate migrations baked into the server image, then exits

## Reverse proxy and TLS

All ports bind to `127.0.0.1`, so run the proxy on the host. [Caddy](https://caddyserver.com/) gets certificates automatically once DNS points at the host and ports 80 and 443 are open. `GF_SERVER_ROOT_URL` must match the public Grafana URL.

Subdomains, with upload clients pointed at `https://api.example.com`:

```caddy
api.example.com {
    reverse_proxy localhost:8000
}

example.com {
    reverse_proxy localhost:3000
}
```

Subpath, with upload clients pointed at `https://example.com/datahub`. The "Try it" client on the server's `/docs` page doesn't work here.

```caddy
example.com {
    handle /datahub/* {
        uri strip_prefix /datahub
        reverse_proxy localhost:8000 {
            # The server is prefix-unaware; restore the stripped prefix on redirects.
            header_down Location ^/ /datahub/
        }
    }
    handle {
        reverse_proxy localhost:3000
    }
}
```

Then open `https://example.com` and log in as `admin` with `GF_SECURITY_ADMIN_PASSWORD`.

## Grafana configuration

Set any [Grafana option](https://grafana.com/docs/grafana/latest/setup-grafana/configure-grafana/#override-configuration-with-environment-variables) as `GF_<SECTION>_<KEY>` in `compose.override.yaml`, as in [Install](#install). `docker compose` loads it automatically.

### Hardening

- `GF_SECURITY_SECRET_KEY` (`openssl rand -base64 32`): without it, Grafana encrypts stored secrets with a public default key, and any copy of `grafana_data` yields `DATAHUB_TOKEN`, which is admin. Set it before the first `docker compose up`. Setting or changing it later breaks alerting contact points (silently, test them) and UI-created data sources; the provisioned data source is rewritten on start.
- Never enable anonymous access with the Admin role on a reachable instance: anyone reaching Grafana becomes a DataHub superadmin.
- `GF_SECURITY_ADMIN_PASSWORD`: only applies when Grafana creates its database. Later, change it in the UI.
- Set `GF_SECURITY_CONTENT_SECURITY_POLICY: "true"`. CSS in an SVG panel (`url()`, `@import`) can load remote resources, so a dashboard editor can track viewers. The default template allows `img-src *`; to block this, set `GF_SECURITY_CONTENT_SECURITY_POLICY_TEMPLATE` to Grafana's default with `img-src 'self' data: blob:`.

### Version

To run another Grafana version (e.g. a security patch), set it in `compose.override.yaml` and follow [Update](#update-to-a-new-release), skipping `git checkout`:

```yaml
services:
  grafana:
    image: grafana/grafana:<version>
```

Untested with the bundled plugin. It also pins later releases and hides their Grafana bumps from Update step 1, so remove it once a release ships that version. To roll back, remove it. `GRAFANA_VERSION` in `.env` is ignored: move it here before updating, or Grafana downgrades.

### Own Grafana

Build the plugin zip and unpack it into Grafana's plugins directory:

```bash
docker build --target plugin-zip --output type=local,dest=out grafana
```

It is unsigned: set `[plugins] allow_loading_unsigned_plugins = vallen-datahub-app,vallen-datahub-datasource,vallen-svg-panel`. Restart Grafana, then add a Vallen DataHub data source with the server URL and `DATAHUB_TOKEN`.

## Admin token

At each start, the server creates the token `_admin` from `DATAHUB_TOKEN`, with `admin` permission on all databases and no expiry. Changes to this token outside `.env` are lost at the next start.

The provisioned Grafana data source uses this token, so a Grafana org Admin has full access to DataHub. Tokens that an Admin creates stay valid after the Admin loses the role. When you remove an Admin, examine these tokens.

To limit a Grafana org to some databases, give its data source a token with `database:read` on those databases. The Databases and Tokens pages then need a second data source with an `admin` token.

### Rotate the admin token

Do this if the value leaked or is lost.

1. Set a new `DATAHUB_TOKEN` in `.env`.
2. `docker compose up -d`

The old value stops working. For a few seconds, Grafana can get `401`, because the server and Grafana restart separately.

Rotation does not delete tokens created with the old value. After a leak, delete the unknown tokens created since then.

## Provisioning an upload client

Load the admin token into the shell:

```bash
export DATAHUB_TOKEN=$(grep ^DATAHUB_TOKEN= .env | cut -d= -f2-)
```

**1. Create a database:**

```bash
curl -X POST http://localhost:8000/v1/databases \
  -H "Authorization: Bearer $DATAHUB_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "plant-a"}'
```

```json
{"name": "plant-a", "createdAt": "2026-04-02T..."}
```

Names are unique, `[A-Za-z0-9][A-Za-z0-9_-]{0,63}`, and identify the database in every later call.

**2. Create a token for the database:**

```bash
curl -X POST http://localhost:8000/v1/tokens \
  -H "Authorization: Bearer $DATAHUB_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"databases": ["plant-a"], "name": "plant-a-uploader", "permissions": ["database:write"]}'
```

```json
{"databases": ["plant-a"], "name": "plant-a-uploader", "createdAt": "...", "permissions": ["database:write"], "prefix": "dh_k7Hj0", "secret": "dh_..."}
```

The `secret` is shown once and never stored in plain text. Configure the upload client to send it as `Authorization: Bearer <token>` on every request. Add `"database:reset"` to the permissions for test rigs that may reset their database's data via `/upload/vjson/v1/dev/*`; production tokens should carry `database:write` only.

Org Admins can also manage databases and tokens in Grafana under Administration → Vallen DataHub → Databases / Tokens.

## Tracing

Off by default. When on, the server traces every request, with a span per database query. A caller that sends a W3C `traceparent`, like Grafana, continues its own trace: a panel query is one trace from Grafana to Postgres.

Export to a collector (e.g. Grafana Alloy) that forwards to your trace backend (e.g. Tempo) with TLS and auth. Run it on the same host or a trusted network: the plugin exports plaintext gRPC only. In `compose.override.yaml`:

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

The server reads the standard [`OTEL_*` variables](https://opentelemetry.io/docs/languages/sdk-configuration/). `OTEL_TRACES_EXPORTER` is `none` (default), `otlp` (over HTTP, or gRPC with `OTEL_EXPORTER_OTLP_PROTOCOL=grpc`) or `console`. To turn tracing off, use `none`, not `OTEL_SDK_DISABLED`, which also drops the trace ids from the logs.

- **Volume:** each write is its own trace of about 9 spans. `OTEL_TRACES_SAMPLER=parentbased_traceidratio` with `OTEL_TRACES_SAMPLER_ARG=0.1` keeps 10 % of them and every trace Grafana starts. To keep all error traces, tail-sample at the collector. Spans the export can't keep up with are dropped; requests never wait for it.
- **Logs:** each request line carries `trace_id`. In Grafana's Loki data source, add a derived field matching `"trace_id":"(\w+)"` that links to the Tempo data source.
- **Trust:** a client's `traceparent` sets its trace id and can force sampling.

## Slow statements

Postgres logs statements that take 5 s or longer: `docker compose logs db | grep duration:`. To change the threshold, copy the db `command` from `compose.yaml` into `compose.override.yaml` and edit `log_min_duration_statement` (`-1` disables it), then `docker compose up -d db`.

## Backup

Postgres:

```bash
docker compose exec db pg_dump -Fc -f /tmp/backup.dump
docker compose cp db:/tmp/backup.dump ./backup.dump
```

Uploads after the dump aren't in it; if that matters, stop the server first (`docker compose stop server`) and start it afterwards (`docker compose start server`). The warning about circular foreign keys on `continuous_agg` is harmless.

Grafana (dashboards, users, alerting), stopped so its database is consistent; `./grafana_data` must not exist yet, or the copy nests inside it:

```bash
docker compose stop grafana
docker compose cp grafana:/var/lib/grafana ./grafana_data
docker compose start grafana
```

Also keep `.env` and `compose.override.yaml`: the Grafana data is unreadable without its secret key.

## Postgres restore

The target must be an empty database on the dump's TimescaleDB version; otherwise `timescaledb_post_restore()` fails and leaves partial data. To replace the current data, wipe the volume and start only db (the full stack would create the schema):

```bash
docker compose down
docker volume rm datahub_db_data
docker compose up -d --wait db
```

Then restore and start the stack:

```bash
docker compose cp ./backup.dump db:/tmp/backup.dump
docker compose exec db psql -X -c "SELECT timescaledb_pre_restore();"
docker compose exec db sh -c 'pg_restore --exit-on-error -d "$PGDATABASE" /tmp/backup.dump'
docker compose exec db psql -X -c "SELECT timescaledb_post_restore();"
docker compose up -d --build
```

Don't add `-j`: parallel restore breaks the TimescaleDB catalogs.

## Update to a new release

1. See which image versions change:
   ```bash
   git fetch
   git diff HEAD <release> -- compose.yaml
   ```
   If both the TimescaleDB version and the `-pgN` suffix of `db.image` change, update one release at a time (`git log --oneline HEAD..<release> -- compose.yaml`).
2. Stop the server and Grafana. If `db.image` changes, take a [Postgres backup](#backup). If `grafana.image` changes, snapshot Grafana (`./grafana_data` must not exist yet, or the copy nests inside it; restore it only under the same [secret key](#hardening)):
   ```bash
   docker compose stop server grafana
   docker compose cp grafana:/var/lib/grafana ./grafana_data
   ```
3. `git checkout <release>`
4. If the TimescaleDB version changed (`ALTER EXTENSION` must be the session's first command, hence `-X`):
   ```bash
   docker compose up -d --wait db
   docker compose exec db psql -X -c "ALTER EXTENSION timescaledb UPDATE;"
   ```
   If `-pgN` changed, `docker compose up -d --wait db` starts an empty cluster for the new major; the old one stays in the volume. Restore the backup with the second block of [Postgres restore](#postgres-restore), without wiping the volume; its last command is step 5.
5. `docker compose up -d --build`
6. If `grafana.image` changed, check `docker compose logs grafana` for migration errors, open a few dashboards and check the Vallen DataHub data source under Connections → Data sources. Roll back now if anything is off: changes made on the new version are lost on rollback.
7. If `-pgN` changed and the new major is healthy, free the old one: `docker compose exec db rm -rf /var/lib/postgresql/<old major>`.

## Roll back

```bash
git checkout <previous release>
```

- `grafana.image` changed: restore the snapshot, without the plugin (its mount is read-only). `-a` gives the files to the grafana user; without it Grafana can't write its database.
  ```bash
  docker compose rm -sf grafana
  docker volume rm datahub_grafana_data
  docker compose create --build grafana
  rm -rf ./grafana_data/plugins/vallen-datahub-app
  docker compose cp -a ./grafana_data/. grafana:/var/lib/grafana/
  ```
- TimescaleDB version changed: the extension can't be downgraded; do a full [Postgres restore](#postgres-restore) of the backup.
- `-pgN` changed: nothing to do; the old cluster is intact. Writes made on the new version are lost. Before retrying the upgrade, remove the new cluster: `docker compose exec db rm -rf /var/lib/postgresql/<new major>`.

Then `docker compose up -d --build --remove-orphans`.
