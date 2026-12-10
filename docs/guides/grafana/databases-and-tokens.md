# Manage databases and tokens

Grafana org Admins can manage databases and tokens under Administration → Vallen DataHub. The pages work only if the **Data source** picked at the top has a token with `admin` permission. Which permissions a client needs: [Tokens](../../concepts/tokens.md). Scripts and AI agents can do the same with the [API](/api/tags/tokens).

![Grafana menu: Administration, Vallen DataHub, Databases](../../images/grafana-admin-menu.png)

## Databases

### Create a database

Under **Databases**, click **New database**, enter a name and click **Create**. A database can't be renamed later.

### Browse tables

Click a database to list its tables, with their title and number of tags and fields. Tables appear once a client uploads. Expand a table for its columns: kind (tag or field), type, unit, pre-aggregation and description. Use these names in the [query editor](./query.md#query-editor).

![DataHub database demo with tables 1, 2 and 3; table 2 has the tag CHAN and the fields DSET, A, E and CNTS](../../images/grafana-admin-database-tables.png)

### Delete

The trash icon next to a database or table, or **Delete** on the database page, deletes it with all its data, after you type its name. It can't be undone.

## Tokens

### Create a token

Next to a database, click **+ Token**: the database and `database:write` are preselected. Enter a name, optionally an **Expires** date, and click **Create**. Or start from **New token** on the **Tokens** page, without a preselected database.

![New token demo-uploader with database:write on demo](../../images/grafana-admin-token-create.png)

Copy the secret. It is shown only once. If lost, delete the token and create a new one.

![Token demo-uploader created: its secret, shown once](../../images/grafana-admin-token-secret.png)

### Review and delete

**Tokens** lists each token's prefix, permissions, databases, creation, last use and expiry. To find which token a client uses, search by name or by [prefix](../../concepts/tokens.md). Expired tokens show a red **expired** badge. System tokens, named with a leading `_` such as `_admin`, and the data source's own token can't be deleted here.
