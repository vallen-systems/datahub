# Tokens

A token is the credential of one client. Whoever has its secret can do what the token permits. Clients send it as `Authorization: Bearer <secret>`; for other schemes, see [Authentication](/api/#authentication).

A token has:

- **Name**: e.g. `uploader`. Names starting with `_` are reserved for the server.
- **Secret**: starts with `dh_`, shown once at creation. The server keeps only its SHA-256 hash; lists show its first 8 characters (`prefix`) to tell tokens apart.
- **Permissions**: what it may do.
- **Databases**: which databases the permissions apply to, or `"*"` for all.
- **Expiry** (optional): after it, requests fail with `401`.

## Permissions {#permissions}

<script setup>
import spec from 'virtual:api-spec'
const { enum: permissions, 'x-enumDescriptions': grants } = spec.components.schemas.Permission
</script>

<table>
  <thead><tr><th>Permission</th><th>Grants</th></tr></thead>
  <tbody>
    <tr v-for="p in permissions" :key="p"><td><code>{{ p }}</code></td><td>{{ grants[p] }}</td></tr>
  </tbody>
</table>

`admin` must stand alone, on `"*"`. A token needs at least one permission, and each database it names must exist.

## Databases {#databases}

Each permission applies to each database of the token. `"*"` includes databases created later. A request outside the token's permissions or databases fails with `403`.

Writes can omit the database if the token has exactly one: [Target database](../guides/write/index.md#target-database).

Deleting a database removes it from every token; the tokens stay.

## One token per client {#one-token-per-client}

Give each client its own token, with only the permissions and databases it needs, and an expiry where possible. A leaked token then reaches only what that client needs, and you can stop one client without touching the others. For example:

| Client                              | `permissions`                      | `databases`     | `expiresAt`            |
| ----------------------------------- | ---------------------------------- | --------------- | ---------------------- |
| [Vallen](../guides/write/vallen.md) | `database:write`, `database:reset` | `ae`            |                        |
| Telegraf                            | `database:write`                   | `weather`       |                        |
| AI agent                            | `database:read`                    | `weather`, `ae` | `2027-06-30T00:00:00Z` |
| Operator                            | `admin`                            | `"*"`           |                        |

## Change or delete a token {#lifecycle}

A token can't be changed. To change its permissions, databases or expiry, create a new token and delete the old one.

Deleting a token stops its clients at their next request, with `401`. Expired tokens stay listed until you delete them. If a secret leaked, see [Leaked token](../self-hosting/security.md#leaked-token).

## Admin token {#admin-token}

At each start, the server creates the token `_admin` from `DATAHUB_TOKEN` in `.env`: `admin` permission on all databases, no expiry. It has no prefix and can't be deleted; to replace it, [rotate it](../self-hosting/security.md#rotate-the-admin-token).

The bundled Grafana data source uses this token, so Grafana org Admins are DataHub admins: [Grafana access](../self-hosting/security.md#grafana-access).
