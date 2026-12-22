<script setup>
import dataModel from '../images/data-model.svg?raw'
import tagsFields from '../images/tags-fields.svg?raw'
</script>

# Data model

DataHub stores time series in databases. A database holds tables; a table has a time column, optional tag columns and field columns.

<div class="diagram" v-html="dataModel" />

## Databases, tables and columns

- **Database**: an isolated scope holding tables, e.g. `weather`, or one per plant or test campaign. [Tokens](./tokens.md) grant access per database.
- **Table**: rows with the same columns, e.g. `stations`, with a name unique in its database. Each row has a time (UTC) and one value per column.
- **Column**: a [tag or a field](#tags-and-fields), with a name unique in its table and an optional description; a field can also have a unit. Its type is a number or boolean for a field, text for a tag. Both the type and whether a column is a tag or a field are fixed when it is created.

An admin creates databases, with the [API](/api/tags/databases) or in the [Grafana admin pages](../guides/grafana/admin-pages.md). [Writes](../guides/write/index.md) create tables and columns as needed.

## Tags and fields {#tags-and-fields}

A tag names where or by what a value was measured: station, machine, sensor, channel. A field holds what was measured. Fields hold numbers or booleans; text exists only in tags.

For example, weather stations in several cities report temperature and humidity. In the table `stations`, the tag `location` names the city; `temp` and `humidity` are fields. Without the tag, each station would need its own column: `temp_munich`, `temp_berlin`, … With it, a new station is a new tag value, and [queries](./query-model.md) filter or group by it.

Time and tag set identify a row: Munich and Berlin can report at the same time, each in its own row. The values of one field for one tag set form a **series**, e.g. `temp` of Munich.

<div class="diagram" v-html="tagsFields" />

Keep the distinct tag values few: never unbounded ids such as serial or order numbers. Each tag set adds series to store and to list in Grafana, and a query grouped by a tag fails once it yields too many series.

### Duplicates {#duplicates}

Each field keeps one value per row. A second `temp` for Munich at 12:00 is ignored: the first stays. So writing the same data again stores nothing twice, except line protocol lines without a timestamp: the server gives them the time it receives them.

## Limits {#limits}

A database holds up to 1000 tables, and a table up to 256 columns, tags and fields together. Line protocol lines that would add a table or column past that are refused with a `400`; other lines are stored. A vJSON setup or command that would is refused whole, with a `422`.

A table also holds about 1000 tag sets. If a write's new tag sets would make a table exceed that, all of them are refused with their rows; rows under existing tag sets and other tables are stored.

If a release lowers a limit, stored data stays as is; only new tables, columns or tag sets past it are refused.

Usual causes:

- A tag with unbounded values, e.g. `pid` from Telegraf's `procstat` input or `container_id` from its `docker` input.
- Many sources in one database, e.g. 100 hosts with 16 cores each in Telegraf's `cpu` table.
- Telegraf's `prometheus` input. With `metric_version = 1` each metric becomes a table, with `2` a column.

Fixes:

- Drop the tag, e.g. with Telegraf's `tagexclude = ["pid"]`.
- Keep only the metrics you need, with Telegraf's `namepass` (tables) or `fieldpass` (columns).
- Split the sources into several databases.
- Delete the table with all its data in the [admin pages](../guides/grafana/admin-pages.md#delete).
