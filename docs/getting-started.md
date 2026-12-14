# Getting started

Install DataHub, write your first data and see it in Grafana.

<p align="center"><img src="./images/mascot-jetpack.webp" alt="" height="220"></p>

> [!TIP]
> DataHub already running? Ask your administrator for the address and a token with `database:write`, then skip to [step 3](#write-data).

## 1. Install {#install}

[Run the stack](./self-hosting/install.md) with Docker Compose on the machine that will host it.

**Check:** `docker compose up -d --wait` succeeds. In Grafana under Connections → Data sources → Vallen DataHub, **Test** shows **Connected**.

## 2. Create a database and token {#database-and-token}

Create a database. Then create a token with `database:write` [permission](./concepts/tokens.md) on that database.  
You can manage both with the [API](/api/) or in the [Grafana admin pages](./guides/grafana/databases-and-tokens.md).

**Check:** You copied the token's secret. DataHub shows it only once.

## 3. Write data {#write-data}

Pick where your data comes from:

| Source                      | Guide                                                                                                                                                                      |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vallen AE Suite             | [Vallen AE Suite](./guides/write/vallen.md): VisualAE exports hits, events and status; the Dashboard Uploader sends them. No code.                                         |
| Sensors, PLCs, MQTT, OPC UA | [Telegraf](./guides/write/telegraf.md): 300+ inputs, configured in one file.                                                                                               |
| Your own scripts            | [Write data](./guides/write/index.md): HTTP with vJSON or InfluxDB line protocol.                                                                                          |
| No data yet                 | [Demo data](../demo/README.md): an acoustic emission plate test with a VisualAE setup. Or write this PC's own metrics with [Telegraf](./guides/write/telegraf.md#example). |

**Check:** The [database page](./guides/grafana/databases-and-tokens.md#browse-tables) lists the new tables.

## 4. Query it in Grafana {#query-in-grafana}

In Grafana, open **Explore** and pick the **Vallen DataHub** data source. Then choose the database and a table to run your first [query](./guides/grafana/query.md).

**Check:** Explore shows your data. Empty? Set the time range to when the data was recorded.

## Next

Use your data:

- Visualize it in dashboards and set up alerts: [Grafana](./guides/grafana/index.md).
- Get it into scripts, Excel or Power BI: [Export data](./guides/export.md).

Run DataHub for others:

- Reach it from the measurement PC and other machines: [Expose to the network](./self-hosting/expose.md).
- Keep it safe and running: [Security](./self-hosting/security.md), [Backup & restore](./self-hosting/backup.md), [Upgrade & roll back](./self-hosting/upgrade.md), [Monitoring](./self-hosting/monitoring.md).
