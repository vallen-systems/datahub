# Configuration

Two files next to `compose.yaml` configure the stack. Run `docker compose up -d` after a change.

- `.env`: the five variables [below](#env); `compose.yaml` reads nothing else from it, so `GF_*` or `OTEL_*` there are ignored.
- `compose.override.yaml`: everything else, e.g. Grafana options and ports. Create it if missing. `docker compose` loads it automatically, and upgrades replace only `compose.yaml`, so your changes stay.

## `.env` {#env}

| Variable            | In `.env.example` | Meaning                                                                                                                                                       |
| ------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_USER`     | `postgres`        | Postgres user. [First start only](#first-start-only).                                                                                                         |
| `POSTGRES_PASSWORD` | `postgres`        | Postgres password. [First start only](#first-start-only). No URL special characters: it goes into the connection URL.                                         |
| `POSTGRES_DB`       | `datahub`         | Postgres database name. [First start only](#first-start-only).                                                                                                |
| `DATAHUB_TOKEN`     | empty, required   | Secret of the [admin token](../concepts/tokens.md#admin-token) `_admin`, at least 32 characters.                                                              |
| `DATAHUB_LOG_LEVEL` | `info`            | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`. `debug` also logs request bodies: [Stored data and logs](./security.md#stored-data-and-logs). |

## `compose.override.yaml` {#override}

Compose merges it into `compose.yaml`: mappings such as `environment` merge by key; lists such as `ports` are appended unless tagged `!override`.

Snippets on these pages are fragments: merge them under the file's single `services:` key and indent with spaces, never tabs. To see where a value landed, print the merged service, e.g. `docker compose config grafana` (shows secrets).

### Grafana options

Set them as `GF_<SECTION>_<KEY>` ([Grafana docs](https://grafana.com/docs/grafana/latest/setup-grafana/configure-grafana/#override-configuration-with-environment-variables)), e.g. SMTP for alert emails:

```yaml
services:
  grafana:
    environment:
      GF_SMTP_ENABLED: "true"
      GF_SMTP_HOST: "smtp.example.com:587"
      GF_SMTP_USER: "grafana@example.com"
      GF_SMTP_PASSWORD: "<password>"
      GF_SMTP_FROM_ADDRESS: "grafana@example.com"
```

The settings that matter for security: [Hardening](./security.md#hardening).

### Ports

Grafana listens on 3000, the server on 8000 and Postgres on 5432, on this machine only. To move one, e.g. Grafana to 3001:

```yaml
services:
  grafana:
    ports: !override
      - "127.0.0.1:3001:3000"
```

Keep `127.0.0.1`: other machines go through the [reverse proxy](./expose.md#reverse-proxy-and-tls). The services reach each other inside Docker, so a new host port changes only the URLs you open or proxy to.

### More

- Server and plugin version: [Pin a release](./upgrade.md#pin-a-release).
- Grafana's public URL: [Reverse proxy & TLS](./expose.md#reverse-proxy-and-tls).
- Trace export: [Tracing](./monitoring.md#tracing).

## First start only {#first-start-only}

Some settings take effect only when their volume is first created. Set them before the first `docker compose up`:

- `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`: Postgres reads them once; changed later, the server fails with `password authentication failed`. To change the password anyway, set it in Postgres too (local connections need no password), then `docker compose up -d`:
  ```bash
  docker compose exec db psql -c "ALTER USER CURRENT_USER PASSWORD '<new password>'"
  ```
- `GF_SECURITY_SECRET_KEY`: changed later, Grafana can't decrypt its stored secrets ([Hardening](./security.md#hardening)).
- `GF_SECURITY_ADMIN_PASSWORD`: Grafana's first admin password; later, change it in the UI.
