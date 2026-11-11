Write [InfluxDB line protocol](https://docs.influxdata.com/influxdb/v2/reference/syntax/line-protocol/) as Telegraf and the InfluxDB client libraries send it.
Set `<server>/influx` as the URL in the client.

The server creates a table for each measurement, a tag column for each tag key and a field column for each field key.
The first write creates them. A write does not create a [database](#tag/databases/POST/v1/databases).

## Line protocol rules

Field values are floats (`float64`), `i` integers (`int64`), `u` integers (`uint64`) or booleans (`bool`).
Integers with an absolute value larger than 2^53 lose precision.
A line without a timestamp gets the time when the server receives the request. A retry stores it again.

The server refuses a line if:

- A measurement, tag key or field key is not a valid name: 1 to 64 characters of `A-Z`, `a-z`, `0-9`, `_` and `-`, with a letter or digit first.
- A tag key or field key is `time`, in upper or lower case.
- A field value is a string.
- A field value has a different type than the field. The first value sets the type: `temp=21` after `temp=21i` is refused. The server also refuses values for a column of a type that line protocol cannot write, e.g. `float32`.
- A key is a tag in one place and a field in another. The first use decides.
- A tag value contains control characters, or the tag set is larger than 2 KiB.

## Differences from InfluxDB

- **The server keeps the first value.** It does not overwrite a stored value (see [Errors](#description/errors)). In one request, too, it keeps the first of two lines with the same series, time and field. InfluxDB keeps the last.
- **Microseconds.** The server rounds times down to microseconds. Points in the same microsecond become one point. The server refuses times more than 2^53 µs from 1970 (about 285 years).
- **Partial writes.** `/influx/write` and `/influx/api/v2/write` store the valid lines and return `400` with a list of the refused lines. InfluxDB 2.x refuses the full batch on a syntax error and returns `422` on a type conflict.
- **No reads.** There is no `/query`, Flux or InfluxQL. Use Grafana to read the data.
- **No v3.** There is no `/api/v3/write_lp`. Use the Telegraf output `influxdb_v2`.

## Configure Telegraf

```toml
[[outputs.influxdb_v2]]
  urls = ["http://datahub:8000/influx"]
  token = "dh_..."
  bucket = "plant-a"

# Or the 1.x output:
# [[outputs.influxdb]]
#   urls = ["http://datahub:8000/influx"]
#   database = "plant-a"
#   password = "dh_..."
#   skip_database_creation = true  # the server does not support CREATE DATABASE

# The server refuses string fields. Drop them, or convert them with processors.converter.
[[inputs.system]]
  fielddrop = ["uptime_format"]

# Replace characters that are not valid in names.
[[processors.strings]]
  [[processors.strings.replace]]
    measurement = "*"
    old = ":"
    new = "_"
```
