# Security

## Network

- Grafana, the server and Postgres listen on `127.0.0.1` only ([ports](./configuration.md#ports)). Other machines reach them through the [reverse proxy](./expose.md#reverse-proxy-and-tls), which terminates TLS, or, on a trusted network, through [opened ports](./expose.md#without-proxy), unencrypted.
- Inside the Docker network, Grafana talks to the server (`http://server:8000`) and the server to Postgres without encryption. Keep the stack on one host.
- Without a token, the server answers only `/health`, `/influx/ping` and the [API docs](/api/#interactive) at `/docs` and `/openapi.json`.

## Tokens

- Give each client its own token: [One token per client](../concepts/tokens.md#one-token-per-client).
- Clients should send the secret over HTTPS only.
- Give [AI agents](../guides/mcp.md#privacy) a token with `database:read` only.

### Admin token

`DATAHUB_TOKEN` in `.env` is the secret of the [admin token](../concepts/tokens.md#admin-token) `_admin`. Keep `.env` readable only by the operators (`chmod 600 .env`). The bundled Grafana data source stores it encrypted with `GF_SECURITY_SECRET_KEY`.

### Rotate the admin token

Do this if the secret leaked or is lost.

1. Set a new `DATAHUB_TOKEN` in `.env`.
2. `docker compose up -d`

The old secret stops working.

### Leaked token

- Token without `admin`: delete it and give the client a new one.
- `_admin`: rotate it. It can't be deleted.
- Other `admin` token: delete it.

An `admin` token can create new tokens, and these stay valid. In the token list, delete unknown tokens created after the leak.

## Grafana access {#grafana-access}

The Grafana data source queries DataHub with its own token, not per user. Everyone who can use it shares that token's access.

- The bundled data source uses the admin token. So a Grafana org Admin is a DataHub admin and can create and delete databases and tokens. Tokens they create stay valid after they lose the role. When you remove an Admin, review the tokens created while they had the role.
- Anyone who may query the data source can read every database its token can read, not only what dashboards show. In Grafana OSS that is every org member. Enterprise and Cloud can restrict it with data source permissions.

To limit an org to some databases, give its data source a token with `database:read` on those databases only. Manage databases and tokens from another org or with the API. An `admin` data source in the limited org would let all its users read all databases.

## Stored data and logs

DataHub doesn't encrypt stored data. The Postgres and Grafana volumes and the backups are plain files: protect them like `.env`, or encrypt the host's disks. Grafana encrypts its own stored secrets (data source tokens, contact points) with `GF_SECURITY_SECRET_KEY`.

Logs never contain token secrets or client IP addresses. `DATAHUB_LOG_LEVEL=debug` logs request bodies, so measurement data, and the Postgres slow-statement log includes query parameters.

## Hardening

Set in [`compose.override.yaml`](./configuration.md#override):

- `GF_SECURITY_SECRET_KEY`, [before the first start](./configuration.md#first-start-only). Without it, Grafana encrypts stored secrets with a public default key, so anyone with a copy of `grafana_data` gets `DATAHUB_TOKEN`. Set later, it breaks data sources created in the UI and alerting contact points, which fail silently: test them. The bundled data source is rewritten on start.
- `GF_SECURITY_ADMIN_PASSWORD`, for unattended installs: Grafana's [first](./configuration.md#first-start-only) admin password instead of `admin`.
- Never enable anonymous access with the Admin role on a reachable instance: anyone reaching Grafana becomes a [DataHub admin](#grafana-access).
- `GF_SECURITY_CONTENT_SECURITY_POLICY: "true"`. SVG panels can load remote images, so a dashboard editor can track viewers; to block this, set `GF_SECURITY_CONTENT_SECURITY_POLICY_TEMPLATE` to Grafana's default with `img-src 'self' data: blob:`.

## Image provenance

CI attests where the server and plugin images were built. To check an image before running it: `gh attestation verify oci://ghcr.io/vallen-systems/datahub-server:<tag> -R vallen-systems/datahub` (same for `datahub-grafana-plugin`).

## Report a vulnerability

See [SECURITY.md](../../SECURITY.md). Don't open a public issue.
