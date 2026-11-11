Create, list and delete tokens. To manage tokens, use a token with `admin` permission.
For the permissions and the databases of a token, see [Authentication](#description/authentication).

`admin` must be the only permission of its token and must apply to `"*"`.
A token with `database:reset` permission must name its databases.

[`POST /v1/tokens`](#tag/tokens/POST/v1/tokens) returns the secret only once. The server keeps only its hash.
Later responses show only its `prefix`.
If you lose a secret, create a new token.

After `expiresAt`, the server refuses the token with `401`. The token stays in the list until you delete it. A token without `expiresAt` does not expire.

You cannot delete `_admin`, the token that the server creates from the `DATAHUB_TOKEN` environment variable.
To replace it, see [Rotate the admin token](https://github.com/vallen-systems/datahub/blob/main/docs/deploy.md#rotate-the-admin-token).
