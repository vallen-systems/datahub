# Demo

Example data to try DataHub end to end: create a database, upload, query and build dashboards in Grafana. The screenshots in [docs/images](../docs/images) show this data at every step.

## Data

Acoustic emission (AE) from a plate test with 4 sensors, recorded in [this video](https://www.youtube.com/watch?v=-gm1zmgUzj4) (2021-02-22 15:49–15:54 UTC).

### Vallen AE Suite

- `plate.pridb`, `plate.tradb`: VisualAE measurement with hits, located events and status.
- `plate.vaex`: VisualAE setup with three Export Processors: located events, hits, status.
- `vjson-setup.json`, `vjson-data.json`: the upload, 3 tables and 243 rows, as sent by Dashboard Uploader R2026.0806 and stored by the server.

## Dashboards

| File | Dashboard |
|---|---|
| `grafana-dashboard-plate.json` | AE plate demo |
| `grafana-dashboard-field-explorer.json` | AE field explorer, with table and field variables |

## Try it

Needs a running DataHub ([Install](../docs/self-hosting/install.md)).

### 1. Create a database and token

Create a database `demo` and a token with `database:write` on it in Grafana under Administration → Vallen DataHub ([Manage databases and tokens](../docs/guides/grafana/databases-and-tokens.md)).

### 2. Upload

With VisualAE and the Dashboard Uploader: open `plate.pridb` with `plate.vaex` in VisualAE and upload the export database ([Vallen AE Suite](../docs/guides/write/vallen.md)).

Without them, send the recorded upload. Download the files:

```bash
curl -fsSL -O https://raw.githubusercontent.com/vallen-systems/datahub/main/demo/vjson-setup.json -O https://raw.githubusercontent.com/vallen-systems/datahub/main/demo/vjson-data.json -O https://raw.githubusercontent.com/vallen-systems/datahub/main/demo/grafana-dashboard-plate.json -O https://raw.githubusercontent.com/vallen-systems/datahub/main/demo/grafana-dashboard-field-explorer.json
```

Then send them, with the token's secret in `UPLOAD_TOKEN`:

```bash
export UPLOAD_TOKEN=dh_...

curl -X POST "http://localhost:8000/upload/vjson/v1/setup?database=demo" \
  -H "Authorization: Bearer $UPLOAD_TOKEN" \
  -H "Content-Type: application/json" \
  -d @vjson-setup.json

curl -X POST "http://localhost:8000/upload/vjson/v1/data?database=demo" \
  -H "Authorization: Bearer $UPLOAD_TOKEN" \
  -H "Content-Type: application/json" \
  -d @vjson-data.json
```

In PowerShell, use `curl.exe` (`curl` alone is an alias of `Invoke-WebRequest`), `$env:UPLOAD_TOKEN = "dh_..."`, `` ` `` for line breaks and `-d "@vjson-setup.json"`.

The database now has three tables.

### 3. Open the dashboard

In Grafana, go to Dashboards → New → Import, upload `grafana-dashboard-plate.json` and pick the Vallen DataHub data source. Import `grafana-dashboard-field-explorer.json` the same way.

![Grafana Import dashboard page with the demo dashboard loaded and the Vallen DataHub data source selected](../docs/images/grafana-dashboard-import.png)

The dashboard opens on the measurement, 2021-02-22 15:49–15:54 UTC. Data source dropdown empty, or panels empty? Open Connections → Data sources → Vallen DataHub and click **Test**.

![Dashboard AE plate demo with amplitude, location, amplitude distribution and hits per channel](../docs/images/grafana-dashboard-plate.png)

The field explorer picks table, field and channels from dropdowns:

![Dashboard AE field explorer with the variables Table, Field and Channel](../docs/images/grafana-dashboard-field-explorer.png)
