<script setup>
import rowsToResult from '../images/query-aggregation.svg?raw'
import results from '../images/query-shapes.svg?raw'
</script>

# Query model

Time series pile up fast: a sensor sampling at 10 Hz writes 26 million values a month, far more than a Grafana panel can show or load.

That's why **every DataHub query aggregates**.
Instead of writing SQL, you define the result, and the server writes the TimescaleDB queries.
The model is small and opinionated on purpose, so the server can optimize SQL, aggregate in the database and cache.

If you need the raw values, [export](../guides/export.md) them instead.

## Anatomy of a query

A query reads one table within the dashboard's time range:

- **Filters**: which [tag](./data-model.md#tags-and-fields) values to include, e.g. `location` is Munich or Berlin.
- **Dimensions**: how to split the rows into groups. They become the axes of the result.
- **Aggregations**: a function over a [field](./data-model.md#tags-and-fields), such as `avg(temp)`, giving one value per group.

In SQL terms, a query fills in the placeholders of one statement:

```sql
SELECT <dimensions>, <aggregations>   -- time bucket, location, avg(temp), max(humidity)
FROM <table>                          -- stations
WHERE <time_range> AND <filters>      -- dashboard range, location in (Munich, Berlin)
GROUP BY <dimensions>
ORDER BY <dimensions>
```

The SQL the server runs looks different, but answers the same question. Here is the example applied to a few rows:

<div class="diagram" v-html="rowsToResult" />

A query is saved as versioned JSON in the dashboard or alert rule, free of storage or SQL details, so it survives DataHub upgrades:

```json
{
  "version": 1,
  "database": "weather",
  "table": "stations",
  "filters": { "tags": { "location": ["Munich", "Berlin"] } },
  "dimensions": [{ "kind": "time" }, { "kind": "tag", "column": "location" }],
  "aggregations": [
    { "column": "temp", "fn": "avg" },
    { "column": "humidity", "fn": "max" }
  ]
}
```

## Dimensions

A dimension groups rows by tag value or into **buckets** of time or a field.
A bucket is a half-open interval of fixed width, such as 10 minutes, labeled by its lower bound.
12:10 lands in [12:10, 12:20), 12:20 in the next bucket.

- **Time**: buckets as wide as the query's [interval](https://grafana.com/docs/grafana/latest/visualizations/panels-visualizations/query-transform-data/#interval), which Grafana calculates from the time range, **Max data points** and **Min interval**. Zooming out widens the buckets, so a panel keeps about the same number of points. Buckets count from Monday, 2000-01-03 00:00 UTC, whatever the range: a `1d` bucket is a UTC day, a `7d` bucket starts on Monday.
- **Field**: buckets of a field's values, e.g. 5 °C of `temp`, with other fields aggregated per bucket: `avg(humidity)` per temperature, or `count` for a histogram. You set the width, or the server picks a round one from the values in the time range.
- **Tag**: one group per value, repeating any shape, e.g. one time series per `location`. A tag that isn't a dimension is [pooled](#pooling-across-tags).

Time and fields pick the shape of the result. A query takes at most two fields, or one beside time. The [query editor](../guides/grafana/data-source.md) has a preset for each shape:

<div class="diagram" v-html="results" />

## Aggregations

An aggregation is a function over a field: `count`, `min`, `max`, `sum`, `avg`, `var`, `stddev`, `first` or `last`. `var` and `stddev` are sample statistics. Each gives one value per group, from that group's rows.

### Pooling across tags

A tag that isn't a dimension doesn't split the groups: rows of all its values share each bucket. They are **pooled**, silently: each aggregation runs over them as if they came from one series. For one series per tag value, add the tag as a dimension.

### Pre-aggregated columns

Clients can upload data that is already aggregated, one value per interval, e.g. `max(A)`, through the [vJSON API](/api/tags/vjson) or from the [Vallen software](../guides/write/vallen.md). Such a column takes only its own function: `max(A)` answers `max`, any other function is refused.

A bucket wider than the stored interval combines multiple pre-aggregated values:

- **Exact**: `min`, `max`, `sum`, `first`, `last` and `count`. Stored counts add up.
- **Exact at a constant sampling rate**: `avg`, the mean of the stored averages. Every interval weighs the same, however many values it held.
- **Too low**: `var` and `stddev`, also averaged. They cover the spread within each interval, not the drift between intervals: with a drift as large as the spread, `stddev` is about 29% too low.

## When a query isn't enough {#when-a-query-isnt-enough}

A query aggregates one table. For anything beyond that, there are two ways:

1. **Grafana**: combine queries with [transformations](https://grafana.com/docs/grafana/latest/visualizations/panels-visualizations/query-transform-data/transform-data/) or alert expressions, e.g.:
   - Two tables in one panel: one query per table, then **Join by field** on time. At the same interval, both return the same buckets.
   - A ratio or difference of fields: **Add field from calculation**, or a **Math** expression in alerts.
   - Change over the range: `last` per time bucket, then **Difference** or **Delta** in a Stat panel.
2. **Export**: [export](../guides/export.md) raw or aggregated data and analyze it in the tool of your choice, e.g. pandas, DuckDB, MATLAB or Excel.

> [!WARNING]
> Querying the database directly with SQL is possible but unsupported: the layout may change between releases.
