# Export data

Export table data as CSV or JSON, or feed it straight into your scripts and tools.

![](../images/mascot-export.webp)

## Endpoint

The endpoint [`/v1/databases/{database}/tables/{table}/data`](/api/exportData) returns a table's rows:

- `from`, `to`: time range as a half-open interval
- `format`: `csv` or `json`
- `select`: fields to include (optional)

Use the secret of a [token](../concepts/tokens.md) with `database:read` on the database.

Each row has `time` (UTC), then the tags, then the fields. Rows are sorted by time:

```csv
time,location,temp,humidity
2026-01-01T00:00:00.000000Z,Berlin,1.2,88.0
2026-01-01T00:00:00.000000Z,Munich,3.5,81.0
2026-01-01T01:00:00.000000Z,Berlin,0.9,89.0
2026-01-01T01:00:00.000000Z,Munich,3.1,83.0
…
```

## Use in your tools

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
```

## Long ranges

Fetch long ranges in parts, e.g. day by day. A cut-off response still has status 200, so check for errors, not the file.
