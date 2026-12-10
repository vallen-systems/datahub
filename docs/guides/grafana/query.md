# Query data in Grafana

The Vallen DataHub data source queries DataHub from dashboards, Explore and [alert rules](./alerts.md). A query reads one table and returns aggregates per bucket, computed by the server, not raw rows. The data source reads with its own token, not per user: [Grafana access](../../self-hosting/security.md#grafana-access).

## Query editor

Pick the **Vallen DataHub** data source in Explore or a dashboard panel, then a **Database** and **Table**. For ready-made panels, import the [demo dashboards](../../../demo/README.md#dashboards).

![The Vallen DataHub query editor in Grafana Explore with database, table, filters, aggregations, dimensions and format](../../images/grafana-query-editor.png)

**Presets** fills in a common query: **Timeseries**, **Per-tag timeseries**, **Statistic**, **Histogram**, **Heatmap over time** and, with two fields, **Heatmap**. Start there and adjust:

- **Filters**: only these tag values, e.g. `CHAN` 1 and 2. Several values match any of them; several tags must all match. Empty is all.
- **Aggregations**: a field and a function: `count`, `min`, `max`, `sum`, `avg`, `var`, `stddev`, `first` or `last`. `var` and `stddev` are sample statistics. Each gives one result named like `max(A)`.
- **Dimensions**: what to group by, at most 8: **Time** and at most one field, or up to two fields without **Time**, plus tags. Without a dimension, each aggregation returns one value over the time range. A query fails with **Query too large** above 1000 [series](../../concepts/data-model.md#tags-and-fields): tag values × aggregations, times the field buckets with **Time**. Filter the tags or drop a dimension.
  - **Time**: one bucket per panel interval (`$__interval_ms`). Grafana derives it from the time range and **Max data points**. Zooming out widens the buckets: the panel loads about the same number of points, and per-bucket results such as `count` change. **Min interval** in the query options sets a floor. Buckets start at fixed times; panels with the same interval line up.
  - A field: value buckets of the width you set, or about 20 buckets of width 1, 2 or 5 × 10ⁿ. A bucket includes its lower edge and is labelled by it: with width 5, 95 lands in 95–100.
  - A tag: one series per tag value, e.g. per `CHAN`.
- **Format**: shapes the result for a Grafana panel. **Auto** picks it from the dimensions.
  - **Time series**: for Time series, Stat and Gauge panels.
  - **Histogram**: one field, for the Histogram panel.
  - **Heatmap**: Time and a field, or two fields, for the Heatmap panel.
  - **Table**: any query.

### Pre-aggregated columns

Some uploads store one value per interval instead of every measured value, e.g. `max(A)` from a Vallen aggregated export. For such a column the editor offers only its own function. A time bucket wider than the stored interval combines several stored values:

- Exact for `min`, `max`, `sum`, `first`, `last` and `count`, and for `avg` at a constant sampling rate.
- Too low for `var` and `stddev`: they average the stored values and miss the drift between intervals.

### Two tables in one panel

Add a query per table, then the **Join by field** transformation (Transform tab) on time. Both queries must run at the same interval.

## Variables

Variables add dropdowns to a dashboard, e.g. to pick the table, field and channel:

![Dashboard AE field explorer with the variables Table, Field and Channel](../../images/grafana-dashboard-field-explorer.png)

In the dashboard settings → Variables → New variable, pick type **Query** and the Vallen DataHub data source. **Query type** lists one of:

- **Databases**
- **Tables** of a database
- **Columns** of a table: **All**, **Fields** or **Tags**
- **Tag values** of a tag column

A variable may use another, e.g. the fields of `$table`:

![Editor of the variable field: query type Columns, table $table, column kind Fields](../../images/grafana-variable-field.png)

Then use them in the query editor, e.g. `$table` as **Table**, `$field` in **Aggregations** and `$channel` in **Filters**. **Database**, **Table** and **Dimensions** take single-value variables. A multi-value variable in **Filters** matches any of its values; in **Aggregations**, it adds one aggregation per column.

The demo dashboard [`grafana-dashboard-field-explorer.json`](../../../demo/grafana-dashboard-field-explorer.json) is built this way.
