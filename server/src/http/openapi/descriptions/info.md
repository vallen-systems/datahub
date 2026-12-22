Vallen DataHub receives time series data from clients, stores it, and serves it to Grafana and other readers.

The server serves plain HTTP on port 8000.
Outside a trusted network, put a TLS proxy in front of the server.
Ignore unknown fields in responses. Newer server versions can add fields.

## Getting started

1. With the admin token, create a [database](#tag/databases/POST/v1/databases).
2. Create a [token](#tag/tokens/POST/v1/tokens) with `database:write` permission.
3. Write with [vJSON](#tag/vjson) or [line protocol](#tag/influx).
4. Query with Grafana or export with [`GET /v1/databases/{database}/tables/{table}/data`](#tag/databases/GET/v1/databases/{database}/tables/{table}/data).

## Concepts

- **Database**: a named, isolated scope, e.g. `weather`, or one per plant or test campaign. It holds tables. Tokens grant access per database.
- **Table**: rows with the same columns, e.g. `stations`. Each row has a time (UTC) and one value per column. In line protocol, a table is a _measurement_; in vJSON, a _virtual channel_.
- **Column**: a tag or a field of a table. Its name is unique in the table. It can have a description, a field also a unit. In vJSON, columns come from _attributes_.
- **Tag**: a column whose text values say where or by what a row was measured, e.g. `location`. One combination of tag values is a _tag set_, e.g. `location=Munich`; a table has one row per time and tag set.
- **Field**: a column that holds measured values: numbers or booleans, e.g. `temp`.
- **Series**: the values of one field for one tag set, e.g. `temp` of Munich.

## Authentication

A **token** is the credential of a client. It has permissions and databases.
Send its **secret** as `Authorization: Bearer <secret>`.
At each start, the server creates the admin token `_admin` from the environment variable `DATAHUB_TOKEN` (at least 32 characters). Use it to create the other tokens. The [InfluxDB endpoints](#tag/influx) also accept `Authorization: Token <secret>`, and Basic auth with the secret as the password and any user name; not the `u` and `p` query parameters.
`GET /health` and `GET /influx/ping` need no token.

A token has a list of databases (`databases`), or `"*"` for all databases, including databases that you create later.
Each permission applies to each database of the token.
Only `admin` implies the others.

The write operations take the database from a query parameter.
A token with exactly one database can omit it. Other tokens get `403` if they omit it.

- `401`: the token is missing or not valid. The response has the header `WWW-Authenticate`.
- `403`: the token is valid, but it does not have the permission or the database. In this case, the header `WWW-Authenticate` has `error="insufficient_scope"`.

To manage tokens, see [Tokens](#tag/tokens).

## Errors

An error response has a `Problem` body (RFC 9457), with `status`, `title` and usually `detail`.
If the request is not valid, `errors` lists each field that failed.
The InfluxDB endpoints return the error body of InfluxDB 1.x or 2.x, except for `413`, `415` and a body that is not valid gzip or deflate.

- After a `4xx` response, correct the request. Do not send it again unchanged.
- After a `5xx` response, retry the request. After `503`, first wait for the number of seconds in `Retry-After`.
- Writes with timestamps are safe to retry. The server does not overwrite stored data: it ignores a value if it already has a value for that series and timestamp. Other `POST` requests can fail with `409` when you send them again.
- After `413`, split the batch into two halves and send each half.
- A `2xx` response does not always mean that the server stored all data. vJSON returns a result for each virtual channel.

## Pagination

List operations return a page: `{ items, nextCursor? }`. The `items` are in byte order of their name.

- `limit` sets the page size: an integer from 1 to 1000, default 100. Any other value returns `400`.
- To get the next page, send the same request with `cursor` set to `nextCursor`. Stop when the page has no `nextCursor`.
- A page before the last can hold fewer than `limit` items. Do not treat a short page as the end.
- Treat `cursor` as opaque: do not build, parse or store it. An invalid cursor returns `400`.
- Pages are not a snapshot. No item is repeated or skipped, but an item created behind the cursor appears only in the next walk.

## Limits

- **Body**: 1 MiB, before and after decompression. Compress large bodies with `Content-Encoding: gzip` or `deflate` (zlib).
- **Names** of databases, tokens, tables and columns: 1 to 64 characters of `A-Z`, `a-z`, `0-9`, `_` and `-`, with a letter or digit first. Names are case-sensitive. A leading `_` is reserved for names that the server owns. Exception: vJSON names a column of pre-aggregated values `fn(ID)`, for example `min(TEMP1)`.
- **Timestamps**: the server rounds them down to microseconds. In JSON, the years are 1 to 9999 UTC; in line protocol, times are at most 2^53 µs (about 285 years) from 1970.
- **Values**: numbers and booleans only; text exists only as tag values. The server stores every value as a 64-bit float (booleans as 0 and 1), so integers with an absolute value larger than 2^53 lose precision. JSON cannot represent NaN and infinite values: send `null` for them.
- **Tables and columns**: up to 1000 tables per database and 256 columns (tags and fields) per table. Line protocol lines past them are refused; a vJSON setup or command past them is refused whole with `422`.
- **Tag sets**: about 1000 per table. A write's new tag sets that would exceed it are refused with their rows; the rest is stored.

## MCP

AI agents can call these operations as tools at `/mcp` ([Model Context Protocol](https://modelcontextprotocol.io), Streamable HTTP), authenticated with `Authorization: Bearer <secret>` only.
Each tool is named by its `operationId`; an agent sees only the tools its token permits, and no tool returns data rows.
