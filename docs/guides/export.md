# Export data

Get a table's rows for a time range as CSV or JSON with one HTTP request.

![](../images/mascot-export.webp)

Send a GET request to:

```text
https://<address>/v1/databases/<database>/tables/<table>/data?from=<start>&to=<end>&format=csv
```

- `from`, `to`: ISO 8601 with `Z` or an offset, e.g. `2026-01-01T00:00:00Z`. Responses are always in UTC. `to` is excluded: `from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z` is one day.
- `select=A,E`: only these fields. Optional.
- `format`: `csv` or `json` (default).

All options: [`readData`](/api/readData).

## Code examples

Use the secret of a [token](../concepts/tokens.md) with `database:read`, not the stack's admin `DATAHUB_TOKEN`. curl and pandas read it from `DATAHUB_READ_TOKEN`.

::: code-group

```bash [curl]
curl "https://datahub.example.com/v1/databases/plant-a/tables/hits/data?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z&format=csv" \
  -H "Authorization: Bearer $DATAHUB_READ_TOKEN"
```

```python [pandas]
import os
import pandas as pd

df = pd.read_csv(
    "https://datahub.example.com/v1/databases/plant-a/tables/hits/data"
    "?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z&format=csv",
    storage_options={"Authorization": f"Bearer {os.environ['DATAHUB_READ_TOKEN']}"},
    parse_dates=["time"],
    dtype={"CHAN": str},
)
```

```sql [DuckDB]
CREATE SECRET (TYPE http, BEARER_TOKEN '<read-token>', SCOPE 'https://datahub.example.com');
SELECT * FROM read_csv(
    'https://datahub.example.com/v1/databases/plant-a/tables/hits/data?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z&format=csv',
    types = {'CHAN': 'VARCHAR'}
);
```

:::

```csv
time,CHAN,A,E
2026-01-01T00:00:00.123456Z,01,52.3,1.8
```

Each row has the time, the tags (labels such as the channel `CHAN`) and the fields (measured values). Read tags as text, so `01` stays `01`.

## Excel and Power BI

1. Excel: **Data** → **From Web**. Power BI: **Get data** → **Web**. Then **Advanced**.
2. **URL parts**: the URL.
3. **HTTP request header parameters**: `Authorization`, value `Bearer <read-token>`.
4. **OK**, then **Transform Data**. Set tag columns such as `CHAN` to **Text**, then **Close & Load** (Excel) or **Close & Apply** (Power BI).

To read another time range, edit the URL in the query's **Source** step. An Excel sheet holds about 1 million rows.

## Large ranges

There's no row limit, but long reads can fail midway: split long ranges. A failed read keeps status 200 but cuts the body short: curl exits with code 18, pandas raises an error. A saved partial file still parses, so check the exit status, not the file.

## Troubleshooting

| Status | Cause |
|---|---|
| `400` | `from` or `to` missing, invalid or without a zone; `to` not after `from`; a field twice in `select`; or an unknown parameter. |
| `401` | Token missing or wrong. |
| `403` | Token lacks `database:read` or this database. |
| `404` | Unknown database or table. |
| `422` | `select` names an unknown column or a tag. |

No rows: no data in the range, or no row has the selected fields.
