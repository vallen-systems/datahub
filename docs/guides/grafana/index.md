# Grafana

The Vallen DataHub plugin adds a data source, alerts and admin pages to Grafana. The bundled stack comes with the plugin and the **Vallen DataHub** data source. To use DataHub in an existing Grafana instance, [install the plugin](../../self-hosting/install.md#existing-grafana).

<p align="center"><img src="../../images/mascot-grafana.webp" alt="" height="220"></p>

## What the plugin adds

- **[Data source](./query.md)**: one query editor for dashboards, Explore, alert rules and variables, with presets for time series, histograms and heatmaps.
- **[Alerts](./alerts.md)**: alert rules on the same queries, notified by email or chat.
- **[Databases and tokens](./databases-and-tokens.md)**: admin pages for org Admins, under Administration → Vallen DataHub. They need a data source token with `admin`.
- **Panels**: visualizations beyond Grafana's own. <Badge type="info" text="beta" />
