<script setup>
// Inlined, not <img>, so the SVG picks up the theme's --vp-c-* colors and follows the dark mode toggle.
import architecture from './images/architecture.svg?raw'
</script>

# What is DataHub?

Vallen DataHub is an open-source time series server built for Grafana. It collects acoustic emission and other sensor data in one place. Grafana dashboards and alerts query it without SQL.

<div class="diagram" v-html="architecture" />

## Write {#write}

Write data with:

- **[Vallen AE Suite](./guides/write/vallen.md)**: hits, events and status from VisualAE, per hit or aggregated per interval, uploaded while you measure.
- **[Telegraf](./guides/write/telegraf.md)**: data from 300+ inputs, e.g. MQTT, Modbus and OPC UA.
- **[HTTP API](./guides/write/index.md)**: vJSON or InfluxDB line protocol, e.g. from InfluxDB client libraries.

## Store {#store}

The server stores the data in TimescaleDB, a PostgreSQL extension for time series:

- **[Databases and tables](./concepts/data-model.md)**: a database per plant or test campaign, created by an admin. Clients create tables and columns as needed.
- **[Tags and fields](./concepts/data-model.md#tags-and-fields)**: tags such as sensor or channel identify each series, for filtering and grouping. Fields hold the measured values, with optional units.
- **Compression**: older data is compressed automatically to save disk space.

## Query {#query}

Query from [Grafana](./guides/grafana/index.md) or over HTTP:

- **[Grafana queries](./guides/grafana/query.md)**: one query editor for dashboards, alerts and Explore, with presets for time series, histograms and heatmaps. Panels can mix DataHub with Grafana's other data sources.
- **[Export](./guides/export.md)**: a table's rows as CSV or JSON, for scripts, pandas or Excel.
- **Server-side aggregation**: millions of points condensed per time interval, value range or tag value, so a query returns about as much data for a year as for an hour.

## Manage {#manage}

Give each client its own [token](./concepts/tokens.md), limited to the databases and permissions it needs. Manage databases and tokens [in Grafana](./guides/grafana/databases-and-tokens.md) or [over HTTP](/api/); [AI agents](./guides/mcp.md) can browse and change them over MCP.
