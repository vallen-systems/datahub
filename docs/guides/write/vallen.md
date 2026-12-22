# Vallen AE Suite

Write AE measurement and analysis data to DataHub:

VisualAE → Export Processor → Dashboard Uploader → DataHub → Grafana

## Before you start {#before-you-start}

- [Vallen AE Suite](https://www.vallen.de/downloads/) installation and license with VisualAE and the Dashboard Uploader.
- The DataHub address and a token with `database:write` for exactly one database. Ask your administrator, or [create one](../grafana/admin-pages.md).
- For the Delete buttons under Dashboard Maintenance, in VisualAE's Dashboard tab: also `database:reset`.

To try it on a recorded measurement, use the [demo data](../../../demo/README.md).

## Export from VisualAE

Add one Export Processor per table you want in DataHub.

![VisualAE with three Export Processors: Events, Hits, Status](../../images/vallen-export-visualae.png)

In each Export Processor, set:

1. **Table**: the export table. Its number becomes the table name in DataHub, e.g. `2`. Its title, e.g. PlateHits, is only a label.
2. **Type of data**: e.g. hits, status or located events.
3. **Attributes**: the values to store, e.g. CHAN, A, E, CNTS. Include CHAN to get one series per channel. Numbers only: DataHub refuses text attributes.
4. **Data processing**:
   - **Individual hits/events**: one row per hit or event. Needed for histograms and per-hit filters.
   - **Aggregated data in regular time intervals**: one row per interval, e.g. max A and count. For high hit rates or long monitoring. Grafana then shows only the [interval values](../../concepts/query-model.md#pre-aggregated-columns), not single hits.

![Export Processor writing hits with CHAN, A, E and CNTS to the table PlateHits](../../images/vallen-export-processor.png)

## Upload

1. In VisualAE, open **Manage Export Database and Dashboard Upload** → **Dashboard** tab and set:
   - **Server address**: pick `http://` or `https://`, then enter the host, e.g. `localhost:8000` or `datahub.example.com`.
   - **Server API Key**: the token's secret.
2. Click **Connect…**. Server Status shows `200: OK`.
3. Click **Synchronize setups now…**. This sends the export setup to DataHub.

   ![Dashboard tab with server address, API key and Synchronize setups now](../../images/vallen-upload-setup.png)

4. Start the Dashboard Uploader program. It uploads new rows from the export database and logs each upload.

   ![Dashboard Uploader after uploading 243 data entries from 3 tables](../../images/vallen-upload-uploader.png)

A value already stored for the same time (and channel) is [ignored](../../concepts/data-model.md#duplicates), so uploading the same rows again stores nothing twice.

Synchronize only adds new tables and attributes. To change or remove one, click **Delete all data and setup…** under **Dashboard Maintenance**, then synchronize again.

## How the data arrives

VisualAE's terms map to DataHub's [data model](../../concepts/data-model.md):

| VisualAE                                           | DataHub                                        |
| -------------------------------------------------- | ---------------------------------------------- |
| Export table, e.g. 2 PlateHits                     | Table `2`, titled `PlateHits`                  |
| Attribute (type, unit, description)                | Field with the same type, unit and description |
| `CHAN` in a hit or status table of individual rows | Tag (text): one series per channel             |
| `AbsDateTime` (UTC)                                | Time                                           |
| Aggregated interval export                         | Pre-aggregated columns, e.g. `max(A)`          |

VisualAE adds the data set number `DSET` to each table. The result in Grafana, under Administration → Vallen DataHub → Databases:

![DataHub database demo with tables 1, 2 and 3; table 2 has the tag CHAN and the fields DSET, A, E and CNTS](../../images/grafana-admin-database-tables.png)

In a dashboard, e.g. the [demo](../../../demo/README.md) AE plate:

![Dashboard AE plate demo with amplitude, location, amplitude distribution and hits per channel](../../images/grafana-dashboard-plate.png)

## Troubleshooting

| Symptom                               | Cause and fix                                                                                                                                                                                                                                                           |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server Status does not show `200: OK` | Check the server address: pick `http://` or `https://`, then enter the host. Open it in a browser. Behind a proxy, use the public address, e.g. `https://datahub.example.com`. On another PC, the server must be [exposed](../../self-hosting/expose.md#without-proxy). |
| Server Status shows `401`             | The API key is wrong or the token expired. Paste the secret again.                                                                                                                                                                                                      |
| Server Status shows `403`             | The token has no `database:write`, or names no, several or all databases (e.g. the admin token). Use a token for exactly one database.                                                                                                                                  |
| Dashboard Uploader logs no uploads    | Click **Synchronize setups now…** first, then check that the export database has new rows.                                                                                                                                                                              |
| Uploaded, but Grafana shows nothing   | Set the time range to the measurement time. Pick table `2`, not PlateHits, in the database the token writes to.                                                                                                                                                         |
| Synchronize fails with `422`          | The setup would exceed a [limit](../../concepts/data-model.md#limits): 1000 tables (virtual channels) per database or 256 attributes per table, `deltaT()` included. Export fewer tables or attributes.                                                                 |
| Some rows are missing                 | Their new tag sets would [exceed their table's limit](../../concepts/data-model.md#limits).                                                                                                                                                                             |
