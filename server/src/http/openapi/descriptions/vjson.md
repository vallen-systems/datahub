Upload time series data as JSON. Declare the structure of the data once, then send rows.

For the database of an upload, see [Authentication](#description/authentication).
The `UPLOAD-API-KEY` header is deprecated. Use `Authorization: Bearer <secret>`.

## Attributes and virtual channels

An **attribute** is one measured quantity, e.g. the peak amplitude in dB.

A **virtual channel** (table) is a group of attributes.
Each data row has one value for each attribute.

| Virtual channel | Attributes                      |
| --------------- | ------------------------------- |
| `hits`          | `AbsDateTime`, `A`, `CNTS`, `E` |
| `events`        | `AbsDateTime`, `X`, `Y`, `LUCY` |

Put attributes into one virtual channel if the client measures them at the same time.
Otherwise, use separate virtual channels, e.g. for hits and parametric inputs.
The rows can be in any order and can be older than the stored rows.

`AbsDateTime` is the timestamp of a row. The server defines it.

In a virtual channel with the property `HIT` or `STATUS`, the attribute `CHAN` is a [tag](#description/concepts).
Reads return `CHAN` as text.
Declare `CHAN` as an attribute and put it in the `attributes` list. The property names are case-sensitive. The server stores other properties but does not use them.

In the [database endpoints](#tag/databases), a virtual channel is a table, and each entry in its `attributes` is a column.

## Reset endpoints

The `dev` endpoints delete data. They require a token with `database:reset` permission.
The old paths `/dev/timeseriesdata` and `/dev/recreate` redirect to them with `308`.
