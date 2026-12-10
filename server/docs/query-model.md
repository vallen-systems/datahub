# Query Model

## Overview

Data is stored narrow: `data(time, tag_set_id, column_id, value)` on a TimescaleDB hypertable.
A field column paired with a tag set is a series; all values are stored as double-precision floats.

A query is bound to one database and one table. Columns share a record inside a table, so
`(tag_set_id, time)` aligns them by construction; across tables nothing guarantees a shared
timestamp, so cross-table correlation is a panel's job (`joinByField`, `joinByLabels`), exact
because the time grid's origin is fixed; an alert rule pairs series by label set in `Math`.

Three layers, structurally separated:

| Layer            | Holds                                                  | Read by                                  |
| ---------------- | ------------------------------------------------------ | ---------------------------------------- |
| **Spec**         | the query itself, persisted in the panel or alert rule | server executor                          |
| **Runtime**      | `range`, `intervalMs`                                  | the Grafana route, folded into the query |
| **Presentation** | `view.format`, persisted in the panel                  | the Grafana route, for the frame builder |

The Go adapter drops `view` under Grafana's `FromAlert` header (alert rules, recording rules and
the rule editor's preview), so those always read the frame the spec's shape infers.

## Spec

Columns are named by their stored name, unique within the table. `min(TEMP1)` is a column name like
any other; nothing parses it.

```ts
type QuerySpec = {
  version: 1;
  database: string;
  table: string;
  filters?: { tags?: TagFilter }; // omitted = all tag sets
  dimensions?: Dimension[];
  aggregations: Aggregation[];
};

type TagFilter = Record<string, string | string[]>; // tag column -> exact value, or any of; ANDed
type Aggregation = { column: string; fn: AggregateFn };

type Dimension =
  | { kind: "time" } // width: Grafana's Interval
  | { kind: "field"; column: string; buckets?: { width: number } } // unset: auto
  | { kind: "tag"; column: string };

type AggregateFn = "count" | "min" | "max" | "sum" | "avg" | "var" | "stddev" | "first" | "last";
```

## Dimensions

A dimension is a GROUP BY axis; an aggregation is an aggregate expression. One generic SQL builder
handles every shape:

```sql
SELECT <dimensions>, <aggregations> GROUP BY <dimensions> ORDER BY <dimensions>
```

The output columns are exactly the dimensions, then the aggregations: a group key is always
returned, and nothing else is.

- **Time** — groups by time buckets via `time_bucket`. The range is always the extent; the
  dimension makes time an output axis.
- **Field** — groups by value buckets via `width_bucket`.
- **Tag** — one group per distinct value of a tag column.

A field column is aggregated, a tag column is grouped by, never the other way round.

## Aggregations

Each aggregation is a field column plus a function, producing one output field named `fn(column)`.
`var` and `stddev` are the sample statistics; `first` and `last` order by `time`; ties across tag sets are unordered.

## Tags

A column name alone addresses a set of series, one per tag set of the table. The spec says what to
do with that set:

|                               |                                                                                                                             |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **filter**, `filters.tags`    | which tag sets take part. Exact equality, a list matching any of its values, ANDed across keys; other tag columns stay free |
| **breakout**, `{kind: 'tag'}` | one group per distinct value of that tag column                                                                             |
| **neither**                   | the aggregation collapses across every matching tag set                                                                     |

A tagless table is the degenerate case: exactly one tag set, no special path. A filter naming a
non-tag column is a 422; a filter matching no tag set is an empty result.

## Buckets

A dimension asks its buckets by width, or leaves the width to the server. A width runs exactly:
never widened or capped; on an integer column it rounds up to a whole number. Nice is the asker's
job (editor, presets, Grafana's Interval).

|        | time                                      | field                                                 |
| ------ | ----------------------------------------- | ----------------------------------------------------- |
| width  | `intervalMs · 1000`, the panel's Interval | as asked; unset, `nice125((max − min) / 20)`          |
| extent | the range `[from, to)`, always            | the data's `[min, max]` over the range and tag filter |
| origin | 2000-01-03                                | 0                                                     |

Auto picks the smallest 1, 2, 5 × 10^k at or above the quotient, about 20 buckets as in Grafana's
heatmap; on an integer column any width rounds up to whole, and a span of 0 runs width 1. Time has
no auto and no override: Min interval is the lever. "About N columns" is the panel's Max data points.

Every bucket is half-open `[lower, upper)`, named by its lower edge, every edge a multiple of the
width from the origin. The grid runs from the bucket holding the first included value through the
bucket holding the last, so a field `max` on an edge gets a bucket of its own, as in Grafana's
histogram. A field with no row in range has no grid (`null`) and answers empty. The result echoes
the grid that ran.

Measured values often sit exactly on edges (0.1 dB, 0.001 V), where plain float `width_bucket`
drops some one bucket low. Both SQL bounds are lowered by a millionth of a bucket, so a value on an
edge lands in the upper bucket; the scan's predicate takes the same bounds, so every row it passes
gets a bucket. Edges are computed in scaled integers, so `0.1 + 2·0.1` labels as `0.3`.

Three ceilings, each a 422, checked before the aggregation scan: at most 1 000 000 result cells
(`∏ grid.count × tag groups × aggregations`), at most 1 000 frame fields, and a field grid within
10^9 buckets of 0, beyond which the edge tolerance no longer covers float error.

## Pre-aggregated columns

A client measuring faster than it reports can condense each window of samples into one number and
upload only that; the column records which function it used. Such a column answers one question,
and a query asking any other is refused with 422 rather than answered with a plausible number that
means nothing.

Which SQL function actually runs is the server's business, because several stored windows land in
one bucket as soon as the user zooms out:

| Stored                           | SQL over a coarser bucket | Exactness                                                                                                 |
| -------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------- |
| `min` `max` `sum` `first` `last` | the same function         | exact                                                                                                     |
| `count`                          | `sum`                     | exact; `count(count)` would return 1 per window                                                           |
| `avg`                            | `avg`                     | exact at a constant sampling rate, where equal windows make the unweighted mean of means the weighted one |
| `var` `stddev`                   | `avg`                     | within-window spread only                                                                                 |

The last row costs accuracy. `avg(stddev)` drops the between-window term of the
[law of total variance](https://en.wikipedia.org/wiki/Law_of_total_variance), so it understates by
however much the window means drift — 29% low when that drift equals the within-window spread,
always an underestimate. Recovering the exact figure needs two series in one output column, which
this model has no shape for.

A table may hold a raw column beside a pre-aggregated one over the same attribute — vJSON documents
the shape, `AbsDateTime, TEMP1, min(TEMP1)` — but no client sends one in practice. The query editor
lists each column on its own: picking `TEMP1` and `min` computes off the raw column and does not
resolve to the stored `min(TEMP1)`.

## Result

Columnar and sparse; row _i_ across all of them is one group, ordered lexicographically by the
dimensions. `dimensions[i]` answers `spec.dimensions[i]`, `aggregations[i]` the _i_-th
aggregation; all values arrays have the same length.

```ts
type QueryResult = { dimensions: DimensionResult[]; aggregations: AggregationResult[] };

type DimensionResult =
  | { kind: "time"; grid: Grid; values: EpochMicroseconds[] } // bucket starts
  | { kind: "field"; column: FieldColumn; grid: Grid | null; values: number[] } // bucket lower edges; null = no data
  | { kind: "tag"; column: TagColumn; values: string[] };

type AggregationResult = { column: FieldColumn; fn: AggregateFn; values: (number | null)[] };

type Grid = { start: number; end: number; width: number; count: number }; // time: µs since epoch; end exclusive
```

Each entry carries its column, not its name.

Bucketed dimensions carry their resolved grid, since the client cannot recompute it: a field's
extent comes from the data, and time's `start` is the bucket-aligned start, not `range.from`.
That grid is absolute — `time_bucket` gets a fixed origin — so adjacent queries join cleanly.

Empty buckets are omitted. Densification is the presentation layer's job. No dimension is one
bucket over the range, omitted too when no queried column has a row: `count` answers empty, not 0.

## Grafana integration

Grafana's range is closed at ms precision (`now/d` ends at `.999`). The route passes
`[from, to + 1 ms)`, the same span in µs, so adjacent dashboard ranges tile exactly.

The server emits the frames: rows are the time dimension if present, else the field dimensions;
every other dimension pivots into the field set, discriminated by labels. No string column ever
reaches a frame — a tag value is only ever a label. `meta.custom.grids`, on the first frame, carries
the resolved grid per dimension, which the editor reads back.

A timeseries is one dataplane-typed frame per series (`timeseries-multi`, else `numeric-multi`),
holding only its own rows: in a wide frame a missed bucket is a null, which alerting reads as NaN.
No series is one empty typed frame (no data). Refusals stay HTTP errors, so a broken rule never
reads as no data.

Labels are the contract alerting reads; names are presentation. Each field carries its tag values
(from breakouts and single-value filters) and its bucket edge once pivoted. Aggregations aren't
labelled, so an alert query takes one aggregation; more give duplicate label sets, which Grafana
rejects.

Every field showing a column gets its description and a unit. Frequent units map to Grafana unit
ids, time, Hz and V rescaling (1500 µs shows as 1.5 ms); any other is `suffix:<unit>`, which never
rescales. The unit follows the function, of the aggregation or of a pre-aggregated
column: `count` drops it, `var` squares it, the rest keep it.

The server's frame builder applies what depends on `view.format`: densification, heatmap cells,
`xMin`/`xMax`/`yMin`, `meta.type`. Only histograms and heatmaps are densified; a timeseries stays
sparse, its time field without `config.interval`: buckets are no expected cadence, so Grafana would
break the line at every empty one. The effective format is
`view.format` where the shape can render it, else `inferFormat(spec)`, read from the time and field
dimensions alone:

| `dimensions`              | Inferred format                             | Alert sees                                                                 |
| ------------------------- | ------------------------------------------- | -------------------------------------------------------------------------- |
| `[]`                      | timeseries (one row, renders in stat/gauge) | one number per aggregation                                                 |
| `[tag]`                   | timeseries                                  | one number per (aggregation × tag value)                                   |
| `[time]`, `[time, tag]`   | timeseries                                  | one series per (aggregation × tag value)                                   |
| `[time, field]`           | timeseries, commonly overridden to heatmap  | one series per bucket; a bucket that first appears is a new alert instance |
| `[field]`, `[field, tag]` | histogram                                   | not alertable                                                              |
| `[field, field]`          | heatmap, with one aggregation               | not alertable                                                              |
| otherwise                 | table                                       | not alertable                                                              |

A tag dimension never changes the format; it multiplies the fields.
