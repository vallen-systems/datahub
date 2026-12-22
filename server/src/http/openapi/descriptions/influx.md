Write [InfluxDB line protocol](https://docs.influxdata.com/influxdb/v2/reference/syntax/line-protocol/) as Telegraf and the InfluxDB client libraries send it.
Set `<server>/influx` as the URL in the client.
The database is `bucket` (2.x) or `db` (1.x); for when to omit it, see [Authentication](#description/authentication).

The server creates a table for each measurement, a tag column for each tag key and a field column for each field key.
The first write creates them. A write does not create a [database](#tag/databases/POST/v1/databases).

## Line protocol rules

Field values are floats (`float64`), `i` integers (`int64`), `u` integers (`uint64`) or booleans (`bool`). For precision, see [Limits](#description/limits).
A line without a timestamp gets the time when the server receives the request. A retry stores it again.

The server refuses a line if:

- A measurement, tag key or field key is not a valid [name](#description/limits).
- A tag key or field key is `time`, in upper or lower case.
- A field value is a string.
- A field value has a different type than the field. The first value sets the type: `temp=21` after `temp=21i` is refused. The server also refuses values for a column of a type that line protocol cannot write, e.g. `float32`.
- A key is a tag in one place and a field in another. The first use decides.
- A tag value contains control characters, or the tag set is larger than 2 KiB.
- It would add a table or column past the [limits](#description/limits).

## Example

With `curl`, on the DataHub host:

```bash
curl -X POST "http://localhost:8000/influx/api/v2/write?bucket=plant-a&precision=s" \
  -H "Authorization: Bearer $TOKEN" \
  --data-binary "pump,line=1 temp=21.5,rpm=1200i 1767225600"
```

A success returns `204`. The 1.x endpoint `/influx/write?db=plant-a` works too.

With a client library, use the InfluxDB 2.x client of your language. Set the URL to `<server>/influx`, the bucket to the database name and the token to the DataHub token. The organization is ignored.

## Differences from InfluxDB

- **The server keeps the first value.** It does not overwrite a stored value (see [Errors](#description/errors)). In one request, too, it keeps the first of two lines with the same series, time and field. InfluxDB keeps the last.
- **Microseconds.** Points in the same microsecond become one point; see [Limits](#description/limits).
- **Partial writes.** `/influx/write` and `/influx/api/v2/write` store the valid lines and return `400` with a list of the refused lines (including lines past the table or column limit) and of the measurements whose new tag sets would exceed the [limit](#description/limits). InfluxDB 2.x refuses the full batch on a syntax error and returns `422` on a type conflict.
- **No InfluxDB reads.** There is no `/query`, Flux or InfluxQL. Query with Grafana or export with [`GET /v1/databases/{database}/tables/{table}/data`](#tag/databases/GET/v1/databases/{database}/tables/{table}/data).
- **No v3.** No `/api/v3/write_lp`. Telegraf: use `outputs.influxdb_v2`.
