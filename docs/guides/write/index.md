# Write data

DataHub takes data over HTTP, as vJSON or InfluxDB line protocol.

![](../../images/mascot-write.webp)

|                       | vJSON                                               | InfluxDB line protocol                               |
| --------------------- | --------------------------------------------------- | ---------------------------------------------------- |
| Used by               | [Vallen AE Suite](./vallen.md) (Dashboard Uploader) | [Telegraf](./telegraf.md), InfluxDB client libraries |
| Tables                | Declared first in a setup                           | Created by the first write                           |
| Tags                  | `CHAN` attribute (hits and status)                  | Any tag key                                          |
| Column types          | Declared in the setup                               | Inferred from the first value                        |
| Timestamp             | ISO 8601 text                                       | Integer, unit set by `precision`                     |
| Database parameter    | `database`                                          | `db` (1.x), `bucket` (2.x)                           |
| Units, descriptions   | Declared in the setup                               | None                                                 |
| Reference and example | [vJSON API](/api/tags/vjson)                        | [InfluxDB API](/api/tags/influx)                     |

## Target database

A write goes to the database named by the database parameter above. A token with exactly one database can omit it.

- `403`: the token lacks `database:write` or the named database, or the URL names none and the token has none (its database was deleted), several or `*`.
- `404`: the database doesn't exist. Writes never create one.

Simplest setup: [one token per writer](../../concepts/tokens.md#one-token-per-client), limited to one database. The URL then needs no parameter, and a leaked token reaches only that database.

## Data that stays elsewhere

Data already in another system, e.g. a database or a weather service, doesn't need uploading: add its [Grafana data source](https://grafana.com/docs/grafana/latest/datasources/). One panel can combine several data sources with the [Mixed data source](https://grafana.com/docs/grafana/latest/panels-visualizations/query-transform-data/#special-data-sources).
