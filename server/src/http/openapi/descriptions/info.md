Vallen DataHub receives time series data from upload clients, stores it, and serves it to Grafana and other readers.

To install and run the server, see the [deployment guide](https://github.com/vallen-systems/datahub/blob/main/docs/deploy.md).

The server serves plain HTTP on port 8000.
Outside a trusted network, put a TLS proxy in front of the server.
Ignore unknown fields in responses. Newer server versions can add fields.

## Getting started

You need a token with `admin` permission.
At startup, the server creates one, `_admin`. Its secret is the value of the `DATAHUB_TOKEN` environment variable.

1. Create the database: [`POST /v1/databases`](#tag/databases/POST/v1/databases).
2. Create a token for that database with `database:write` permission: [`POST /v1/tokens`](#tag/tokens/POST/v1/tokens).
3. With that token, declare the [attributes and virtual channels](#tag/vjson): [`POST /upload/vjson/v1/setup`](#tag/vjson/POST/upload/vjson/v1/setup). Do this once for each database.
4. Send data: [`POST /upload/vjson/v1/data`](#tag/vjson/POST/upload/vjson/v1/data).
5. Add attributes or virtual channels later: [`POST /upload/vjson/v1/commands`](#tag/vjson/POST/upload/vjson/v1/commands).

For InfluxDB clients, do steps 1 and 2. Then send [line protocol](#tag/influx) to `/influx`.
The first write creates the tables and columns.

To read the data, use Grafana or [`GET /v1/databases/{database}/tables/{table}/data`](#tag/databases/GET/v1/databases/{database}/tables/{table}/data).

## Concepts

- **Database**: the isolated scope that an upload client writes into. It owns its tables and data. Its name is unique.
- **Table**: time series data that a client samples at the same times. The client uploads one row for each timestamp. The vJSON API calls a table a _virtual channel_.
- **Column**: one quantity of a table, e.g. a temperature. Each row has one value for it. Its name is unique in its table. In vJSON, the columns come from _attributes_.
- **Tag** and **field**: the two kinds of columns. A tag identifies a series, e.g. a sensor channel. A field holds a measured value.
- **Series**: the rows of a table with the same tag values.

## Authentication

A **token** is the credential of a client. It has permissions and databases.
Send its **secret** as `Authorization: Bearer <secret>`. The [InfluxDB endpoints](#tag/influx) also accept the formats of InfluxDB clients.
`GET /health` and `GET /influx/ping` need no token.

| Permission       | Grants                                                       |
| ---------------- | ------------------------------------------------------------ |
| `admin`          | Manage databases and tokens. Includes all other permissions. |
| `database:read`  | Read databases, tables and data, e.g. from Grafana.          |
| `database:write` | Write tables, columns and data.                              |
| `database:reset` | Delete all tables and data of a database.                    |

A token has a list of databases (`databases`), or `"*"` for all databases, including databases that you create later.
Each permission applies to each database of the token.
The other permissions do not include each other.

The upload endpoints take the database from a query parameter.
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
- Data uploads with timestamps are safe to retry. The server does not overwrite stored data: it ignores a value if it already has a value for that column and timestamp. Other `POST` requests can fail with `409` when you send them again.
- After `413`, split the batch into two halves and send each half.
- A `2xx` response does not always mean that the server stored all data. vJSON returns a result for each virtual channel.

## Limits

- **Body**: 1 MiB, before and after decompression. Compress large bodies with `Content-Encoding: gzip` or `deflate` (zlib).
- **Names** of databases, tokens and tables: 1 to 64 characters of `A-Z`, `a-z`, `0-9`, `_` and `-`, with a letter or digit first. Names are case-sensitive.
- **Timestamps**: the server rounds them down to microseconds. In JSON, the years are 1 to 9999 UTC.
- **Values**: JSON cannot represent NaN and infinite values. Send `null` for them.

## MCP

AI agents can call some endpoints with the [Model Context Protocol](https://modelcontextprotocol.io).
Connect an MCP client to `/mcp` (Streamable HTTP) and send the secret as `Authorization: Bearer <secret>`.
An MCP client lists the tools. Each tool calls one endpoint and needs its [permission](#description/authentication).
