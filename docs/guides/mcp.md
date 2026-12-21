# AI agents (MCP)

Let an AI agent such as Claude browse and manage your databases, tables and tokens through the [Model Context Protocol](https://modelcontextprotocol.io) (MCP).

<p align="center"><img src="../images/mascot-mcp.webp" alt="" height="220"></p>

With a [token](../concepts/tokens.md) with `database:read`, the agent can browse databases and tables. With `admin`, it can also create and delete databases, delete tables, and list and delete tokens. It can't create tokens or read measured data, as no tool returns rows. To analyze data, use Grafana or [export it over HTTP](./export.md).

## Endpoint

- URL: `http://localhost:8000/mcp` on the DataHub host, otherwise the proxy address, e.g. `https://datahub.example.com/mcp`
- Transport: Streamable HTTP
- Auth: `Authorization: Bearer <secret>` only.

## Tools

The agent sees only the tools its token permits, and each call checks the token again. Each tool is one [API](/api/) operation, named by its `operationId`, e.g. `listTables`.

The delete tools have no undo: give an agent `admin` only if you review each call before it runs.

## Claude Code

```bash
claude mcp add --transport http datahub https://datahub.example.com/mcp \
  --header "Authorization: Bearer <secret>"
```

Add `--scope user` to use it in all projects. Don't use `--scope project`: it writes the secret to `.mcp.json`, which is usually committed.

Check the connection with `claude mcp list` or `/mcp` inside Claude Code.

Example prompts:

- "Which DataHub databases can you see?"
- "List the tables in weather with their tags and fields."
- "Which columns of weather/stations have a unit, and which?"
- "What permissions does your DataHub token have?"

## Claude (web, Desktop)

Add DataHub as a [custom connector](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp):

- URL: the `/mcp` address
- Authentication: **No sign-in**
- Request headers: `Authorization`, value `Bearer <secret>`

The authentication can't be edited later: to change it, remove the connector and add it again. Connectors belong to your Claude account and work on web, Desktop and mobile. On Team and Enterprise, only Owners add them.

Claude connects from Anthropic's cloud, not from your computer, so DataHub must be reachable from the internet (or allow Anthropic's IP ranges) over [HTTPS on port 443](../self-hosting/expose.md#reverse-proxy-and-tls). If DataHub is only on your internal network, use Claude Code instead.

## Privacy

- Tool results go to the AI provider (e.g. Anthropic) along with your prompts: database, table and column names, units, descriptions, and with `admin` the token list.
- In Claude, Anthropic stores the secret, encrypted, with the connector. On Team and Enterprise plans, all members use that one token.
- Table titles, descriptions and units come from the upload clients. Text in them can try to steer the agent (prompt injection). Another reason to keep the token at `database:read`.

## Troubleshooting

| Symptom                                                                                                                                        | Cause and fix                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude mcp list` shows `Failed to connect` or `Needs authentication`                                                                          | Wrong URL (it ends in `/mcp`), DataHub not reachable from your computer, or the header is missing or wrong. DataHub answers `Missing token` or `Invalid token`. Remove and add the server again with the right `--header`. |
| A tool you expect is missing                                                                                                                   | The token lacks its permission. Ask the agent to call `getCurrentToken`, then use a token with the [permission](#tools) the tool needs.                                                                                    |
| A tool fails with `Token lacks database "weather"`                                                                                             | The token doesn't include that database. Use a token for that database, or for all (`"*"`).                                                                                                                                |
| A tool fails with `Unknown database: weather`, `Unknown table: stations`, `Unknown column: stations/city` or `Not a tag: stations/temperature` | The name is wrong; names are case-sensitive. Ask the agent to list databases or tables first. Only tag columns have values.                                                                                                |
| Claude can't add the connector                                                                                                                 | DataHub isn't reachable from the internet over HTTPS on port 443.                                                                                                                                                          |
