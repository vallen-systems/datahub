# Grafana data source

The **Vallen DataHub** data source queries DataHub from dashboards, Explore, variables and [alert rules](#alerts). Every query aggregates; the [query model](../../concepts/query-model.md) explains filters, dimensions and aggregations. The data source reads with its own token, not per user: [Grafana access](../../self-hosting/security.md#grafana-access).

## Build a query

Pick the **Vallen DataHub** data source in Explore or a dashboard panel, then a **Database** and **Table**. Picking another database or table starts a new query. For ready-made panels, import the [demo dashboards](../../../demo/README.md#dashboards).

![The Vallen DataHub query editor in Grafana Explore with database, table, filters, aggregations, dimensions and format](../../images/grafana-query-editor.png)

Start from **Presets**, one per [result shape](../../concepts/query-model.md#dimensions): **Timeseries**, **Statistic**, **Histogram**, **Heatmap over time** (Time and a field) and **Heatmap** (two fields). Then adjust:

- **Filters**: tag values to include, e.g. `CHAN` 1 and 2. Several values match any of them; several tags must all match. Empty is all.
- **Aggregations**: a field and a [function](../../concepts/query-model.md#aggregations), named like `max(A)` in the result. A [pre-aggregated column](../../concepts/query-model.md#pre-aggregated-columns) offers only its own function.
- **Dimensions**: **Time**, fields and tags, see [dimensions](../../concepts/query-model.md#dimensions). **Min interval** in the query options sets a floor for the time buckets. Too many buckets or series fail with **Query too large**: filter, or drop a dimension.
- **Format**: shapes the result for a Grafana panel. **Auto** picks it from the dimensions.
  - **Time series**: for Time series, Stat and Gauge panels.
  - **Histogram**: one field, for the Histogram panel.
  - **Heatmap**: Time and a field, or two fields, for the Heatmap panel.
  - **Table**: any query.

To combine tables or fields, see [when a query isn't enough](../../concepts/query-model.md#when-a-query-isnt-enough).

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

## Alerts

Alert rules use the same query editor and notify by email or chat; more in the [Grafana alerting docs](https://grafana.com/docs/grafana/latest/alerting/).

### Example

Alert when a channel's hit amplitude exceeds 95 dB:

1. In Alerting → Alert rules → New alert rule, name it `Hit amplitude above 95 dB`.
2. Query **A**: table `2`, aggregation `max` of `A`, dimension `CHAN`. Without a **Time** dimension, it returns one max per channel over the query's time range, set under **Options**.

   ![Query A returns one max(A) per CHAN](../../images/grafana-alert-query.png)

3. Expression **B**: **Threshold**, input `A`, **IS ABOVE** `95`. Each channel is its own alert instance.

   ![Threshold B: A is above 95; CHAN 1 to 4 firing](../../images/grafana-alert-condition.png)

4. Pick a folder and an evaluation group.
5. For email or chat, pick a contact point, created under Alerting → Contact points. Email needs [SMTP](../../self-hosting/configuration.md#grafana-options). Then save.

### What an alert can evaluate

- One aggregation per query.
- Literal names: dashboard variables aren't resolved.
- **Format** is ignored.
- No transformations: combine queries with a **Math** expression.
- **Not alertable** next to **Format** marks a query alerts usually can't use; hover its icon for the reason.

| Dimensions          | Alert sees                                                                                                    | Condition              |
| ------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------- |
| none                | One number                                                                                                    | Threshold              |
| tags                | One number per tag value                                                                                      | Threshold              |
| Time (and tags)     | One series per tag value                                                                                      | Reduce, then Threshold |
| Time and a field    | One series per field bucket, each new one an alert instance. Works, though the editor shows **Not alertable** | Reduce, then Threshold |
| fields without Time | Not alertable                                                                                                 |                        |
