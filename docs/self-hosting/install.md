# Install

Install DataHub on a single machine with Docker Compose. To reach it from other machines, see [Expose to the network](./expose.md).

## Requirements

- Docker with Compose 2.24.4 or newer. Check: `docker compose version`.
  - Linux: [Docker Engine](https://docs.docker.com/engine/install/). The distribution's `docker.io` packages often ship an older Compose.
  - Windows: [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/).
- 8 GB RAM. The database settings in `compose.yaml` assume about 4 GB for Postgres; to change them, override `db.command` in [`compose.override.yaml`](./configuration.md#override).
- Internet access to `ghcr.io` and Docker Hub, to download the images.

By installing, you accept the licenses of the software DataHub runs, notably the [Timescale License](https://github.com/timescale/timescaledb/blob/main/tsl/LICENSE-TIMESCALE) of TimescaleDB Community Edition. See [License](../../README.md#license).

## 1. Get the files

Download [`compose.yaml`](/compose.yaml){download} and [`env.example`](/env.example){download} into a new folder, e.g. `datahub`, and rename `env.example` to `.env`. Or, on a server without a browser:

```bash
mkdir datahub
cd datahub
curl -fsSL https://raw.githubusercontent.com/vallen-systems/datahub/main/compose.yaml -O
curl -fsSL https://raw.githubusercontent.com/vallen-systems/datahub/main/.env.example -o .env
```

In Windows PowerShell, write `curl.exe` instead of `curl`.

Run all commands in this folder.

:::: details File contents
::: code-group
<<< ../../compose.yaml
<<< ../../.env.example{ini} [.env]
:::
::::

## 2. Set the secrets

Set three secrets before the first start: a changed database password stops the server from connecting, and a changed Grafana secret key breaks the secrets Grafana stored ([why](./configuration.md#first-start-only)). Generate each with `openssl rand -hex 32`, or without OpenSSL (e.g. on Windows) `docker run --rm alpine/openssl rand -hex 32`. A password manager works too: letters and digits only, at least 32 characters.

1. In `.env`:
   - `DATAHUB_TOKEN`: admin token for the API and the Grafana data source.
   - `POSTGRES_PASSWORD`: the database password.
2. Create `compose.override.yaml` next to `compose.yaml` with Grafana's [secret key](./security.md#hardening). Indent with spaces, not tabs; later additions [go under the same `services:`](./configuration.md#override):

   ```yaml
   services:
     grafana:
       environment:
         GF_SECURITY_SECRET_KEY: "<secret>"
   ```

   Check: `docker compose config grafana` lists your key under `environment`.

Other variables: [Configuration](./configuration.md).

## 3. Start

```bash
docker compose up -d --wait
```

The first start downloads the images, which takes a few minutes. `--wait` returns once `db`, `server` and `grafana` are healthy. `migrate` and `grafana-plugin` run once and exit.

## 4. Check

1. Open Grafana at http://localhost:3000 and log in as `admin` / `admin`. Grafana asks for a new password.
2. Under Connections → Data sources → Vallen DataHub, click **Test**. It shows **Connected** when the server, the token and the database work.

Next: [create a database and token](../getting-started.md#database-and-token).

## Existing Grafana {#existing-grafana}

The stack bundles Grafana with the plugin and a **Vallen DataHub** data source that has the admin token. To use an existing Grafana instance instead:

1. Exclude the bundled Grafana in `compose.override.yaml` (every later `docker compose up -d` then skips it too), then `docker compose up -d --wait`:
   ```yaml
   services:
     grafana:
       profiles: [bundled-grafana]
     grafana-plugin:
       profiles: [bundled-grafana]
   ```
2. Get the plugin into Grafana's plugins directory, as `vallen-datahub-app`: unpack `vallen-datahub-app-<version>.zip` from [Releases](https://github.com/vallen-systems/datahub/releases), or copy the current `main` build from the image (Linux Grafana only):
   ```bash
   docker create --name plugin ghcr.io/vallen-systems/datahub-grafana-plugin:main
   docker cp plugin:/plugin/. <plugins dir>/vallen-datahub-app
   docker rm plugin
   ```
3. In Grafana's config, allow the unsigned plugins and put the admin pages under Administration (else they appear under Apps), then restart Grafana:
   ```ini
   [plugins]
   allow_loading_unsigned_plugins = vallen-datahub-app,vallen-datahub-datasource,vallen-svg-panel

   [navigation.app_sections]
   vallen-datahub-app = cfg
   ```
4. Under Connections → Data sources, add **Vallen DataHub** and set:
   - **URL**: the DataHub server's [proxy URL](./expose.md), e.g. `https://datahub.example.com`. `127.0.0.1:8000` works only if Grafana runs on this host, outside a container.
   - **Token**: a token with `database:read` on the databases to show. The admin pages need one with `admin`.

   **Test** shows **Connected**.

![Vallen DataHub data source with URL, token and Connected](../images/grafana-setup-datasource.png)

## Troubleshooting

| Symptom                                                                  | Cause and fix                                                                                                                                       |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `required variable DATAHUB_TOKEN is missing a value`                     | Set it in `.env`, in the folder you run `docker compose` in. On Windows, check the file isn't named `.env.txt` (`dir` shows the real name).         |
| `yaml: …` or `validating …compose.override.yaml: …`                      | `compose.override.yaml` is malformed: indent with spaces, not tabs, and keep a single `services:` key. See [Override](./configuration.md#override). |
| `port is already allocated` or `address already in use`                  | Another program uses port 3000 (`grafana`), 8000 (`server`) or 5432 (`db`). Stop it, or [change the host port](./configuration.md#ports).           |
| Pulling an image fails                                                   | No access to `ghcr.io` or Docker Hub: check the proxy or firewall.                                                                                  |
| `--wait` fails, or `server` keeps restarting                             | `docker compose logs server migrate`. Often `DATAHUB_TOKEN` is shorter than 32 characters.                                                          |
| `server` or `migrate` logs `password authentication failed for user "…"` | `POSTGRES_PASSWORD` changed after the first start: [set it in Postgres too](./configuration.md#first-start-only).                                   |
