Write time series data as JSON. Declare the structure of the data once, then send rows.

For the database to write to, see [Authentication](#description/authentication).
The `UPLOAD-API-KEY` header is deprecated. Use `Authorization: Bearer <secret>`.

## Attributes and virtual channels

An **attribute** is one measured quantity, e.g. the peak amplitude in dB.

A **virtual channel** (table) is a group of attributes.
Each data row has one value per `attributes` entry.

| Virtual channel | Attributes                      |
| --------------- | ------------------------------- |
| `hits`          | `AbsDateTime`, `A`, `CNTS`, `E` |
| `events`        | `AbsDateTime`, `X`, `Y`, `LUCY` |

Put attributes into one virtual channel if the client measures them at the same time.
Otherwise, use separate virtual channels, e.g. for hits and parametric inputs.
The rows can be in any order and can be older than the stored rows.

`AbsDateTime` is the row timestamp, defined by the server; a declaration is ignored. List it first in each virtual channel's `attributes`.

In a virtual channel whose `prop` includes `HIT` or `STATUS` (case-sensitive), `CHAN` is a [tag](#description/concepts); reads return it as text. Declare `CHAN` and list it in `attributes`.
The server stores other properties but does not use them.

## Example

Declare the attributes and a virtual channel once, then send rows. Each row is `[virtual channel, time, ...values]`, with one value per `attributes` entry after `AbsDateTime`:

```bash
curl -X POST "http://localhost:8000/upload/vjson/v1/setup?database=plant-a" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"attributes": {"A": {"type": "float32", "descr": "Amplitude", "unit": "dB", "softLimits": [0, 134], "format": "%.2f"}},
       "virtual_channels": {"hits": {"name": "Hits", "attributes": ["AbsDateTime", "A"]}}}'

curl -X POST "http://localhost:8000/upload/vjson/v1/data?database=plant-a" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"data": [["hits", "2026-01-21T12:50:23Z", 79.23], ["hits", "2026-01-21T12:52:23Z", 73.52]]}'
```

The data response has a result per virtual channel, `success` (stored rows) or `error`. Check each: `201` doesn't mean all rows were stored.

```json
{ "hits": { "success": 2 } }
```

A second setup fails with `409`. To add attributes or virtual channels later, use [`/upload/vjson/v1/commands`](#tag/vjson/POST/upload/vjson/v1/commands).

## Reset endpoints

The `dev` endpoints delete data. They require a token with `database:reset` permission.
The old paths `/dev/timeseriesdata` and `/dev/recreate` redirect to them with `308`.
