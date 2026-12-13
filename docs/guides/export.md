# Export data

Export table data as CSV or JSON, or feed it straight into your scripts and tools.

<p align="center"><img src="../images/mascot-export.webp" alt="" height="220"></p>

## Endpoint

[`/v1/databases/{database}/tables/{table}/data`](/api/exportData) returns the rows of a table between `from` and `to`, sorted by time, in the `format` you choose: `csv` or `json`.
Each row has `time`, the [tags](../concepts/data-model.md#tags-and-fields), then the fields.
It requires a [token](../concepts/tokens.md) with `database:read` on the database.

### Raw data

One row per time and tag set. Use `select` to choose fields; `time` and the tags always come along. Omit it to get all fields.

```bash
curl -G https://datahub.example.com/v1/databases/weather/tables/stations/data \
  -H "Authorization: Bearer <secret>" \
  -d from=2026-01-01T00:00:00Z \
  -d to=2026-01-02T00:00:00Z \
  -d select=temp,humidity \
  -d format=csv
```

```csv
time,location,temp,humidity
2026-01-01T00:00:00.000000Z,Berlin,1.2,88.0
2026-01-01T00:00:00.000000Z,Munich,3.5,81.0
2026-01-01T00:01:00.000000Z,Berlin,1.3,88.0
2026-01-01T00:01:00.000000Z,Munich,3.4,81.0
…
```

### Aggregated data

One row per interval and tag set. Add `interval`, e.g. `15m`, `1h` or `1d`. Then `select` is required and takes [functions](/api/exportData) of fields, e.g. `max(temp)`.

```bash{5-6}
curl -G https://datahub.example.com/v1/databases/weather/tables/stations/data \
  -H "Authorization: Bearer <secret>" \
  -d from=2026-01-01T00:00:00Z \
  -d to=2026-01-02T00:00:00Z \
  -d interval=1h \
  -d "select=max(temp),avg(humidity)" \
  -d format=csv
```

```csv
time,location,max(temp),avg(humidity)
2026-01-01T00:00:00.000000Z,Berlin,1.4,88.2
2026-01-01T00:00:00.000000Z,Munich,3.9,81.5
2026-01-01T01:00:00.000000Z,Berlin,1.1,89.0
2026-01-01T01:00:00.000000Z,Munich,3.3,82.7
…
```

`time` is the start of each interval. Intervals start at fixed times, not at `from`, so with the same `interval` every table and request gets the same timestamps. This makes it easy to combine data from several tables: join them on `time` and the tags they share, no resampling needed.

## Use in your tools

The examples fetch raw data. For aggregates, also pass `interval` and `select`.

### Excel and Power BI

Load the data into a sheet or report:

1. Excel: **Data** → **From Web**. Power BI: **Get data** → **Web**. Then **Advanced**.
2. **URL parts**: enter each line as a part, using **Add part** for the next:
   ```text
   https://datahub.example.com/v1/databases/weather/tables/stations/data
   ?from=2026-01-01T00:00:00Z
   &to=2026-01-02T00:00:00Z
   &format=csv
   ```
3. **HTTP request header parameters**: `Authorization`, value `Bearer <secret>`.
4. **OK**, then **Load**.

To read another time range, edit the URL in the query's **Source** step.
An Excel sheet holds about 1 million rows.

### Python (pandas)

Read the data straight into a pandas DataFrame for analysis:

```python
from urllib.parse import urlencode

import pandas as pd

params = urlencode({"from": "2026-01-01T00:00:00Z", "to": "2026-01-02T00:00:00Z", "format": "csv"})
df = pd.read_csv(
    f"https://datahub.example.com/v1/databases/weather/tables/stations/data?{params}",
    storage_options={"Authorization": "Bearer <secret>"},
    parse_dates=["time"],
)
```

### PowerShell

Save a CSV file, e.g. from a scheduled task:

```powershell
$request = @{
    Uri     = "https://datahub.example.com/v1/databases/weather/tables/stations/data"
    Body    = @{ from = "2026-01-01T00:00:00Z"; to = "2026-01-02T00:00:00Z"; format = "csv" }
    Headers = @{ Authorization = "Bearer <secret>" }
    OutFile = "stations.csv"
}
Invoke-WebRequest @request -UseBasicParsing
```

### DuckDB

Load the data into DuckDB and query it with SQL:

```sql
CREATE SECRET (TYPE http, BEARER_TOKEN '<secret>', SCOPE 'https://datahub.example.com');
CREATE TABLE stations AS SELECT * FROM read_csv(
    'https://datahub.example.com/v1/databases/weather/tables/stations/data?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z&format=csv'
);

SELECT location, avg(temp) FROM stations GROUP BY location;
-- With interval, quote the aggregated columns: max("max(temp)")
```

## Long ranges

For charts and overviews, aggregate to get less data. Fetch long raw ranges in parts, e.g. day by day. `to` is excluded, so consecutive parts neither overlap nor miss points. A cut-off response still has status 200, so check your HTTP client's error, not whether the file looks complete.
