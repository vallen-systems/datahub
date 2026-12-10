# Upgrade & roll back

Run the commands on the DataHub host, in the folder with [`compose.yaml`](./install.md).

Two things change on an upgrade:

- **Server and plugin**: `compose.yaml` runs the images tagged `main`, rebuilt on every change to `main`. `docker compose pull` fetches the newest, or you [pin a release](#pin-a-release).
- **TimescaleDB and Grafana**: their versions are fixed in `compose.yaml`; a newer `compose.yaml` brings new ones.

## Pin a release

> [!NOTE]
> No release yet: `main` is the only tag. Pinning, and rolling back the server and plugin, start with the first release.

To control when the server and plugin change, and to roll them back, pin them to a version from [Releases](https://github.com/vallen-systems/datahub/releases) in `compose.override.yaml`. `migrate` and `server` must use the same version:

```yaml
services:
  migrate:
    image: ghcr.io/vallen-systems/datahub-server:X.Y.Z
  server:
    image: ghcr.io/vallen-systems/datahub-server:X.Y.Z
  grafana-plugin:
    image: ghcr.io/vallen-systems/datahub-grafana-plugin:X.Y.Z
```

To run another Grafana version (e.g. a security patch), set `grafana.image` to `grafana/grafana:<version>` the same way and follow [Upgrade](#upgrade) from step 2. The bundled plugin is untested with other versions. While the override is set, Grafana bumps in a new `compose.yaml` have no effect, so step 1's diff won't warn you about them. Remove the override once `compose.yaml` ships that version, or to roll back.

## Upgrade

1. Download the new `compose.yaml` next to the current one and see whether the TimescaleDB or Grafana version changes:
   ```bash
   curl -fsSL -o compose.new.yaml https://raw.githubusercontent.com/vallen-systems/datahub/main/compose.yaml
   diff compose.yaml compose.new.yaml
   ```
   If both the TimescaleDB version and the `-pgN` suffix of `db.image` change, upgrade one change at a time, with the versions in between from the file's [history](https://github.com/vallen-systems/datahub/commits/main/compose.yaml).
2. Stop the server and Grafana, and take a [Postgres dump](./backup.md#backup-postgres) under its own name, so later backups don't overwrite it:
   ```bash
   docker compose stop server grafana
   docker compose exec db pg_dump -Fc -f /tmp/backup.dump
   docker compose cp db:/tmp/backup.dump ../datahub-backups/pre-upgrade.dump
   ```
   If `grafana.image` changes, also copy the Grafana volume:
   ```bash
   docker run --rm -v datahub_grafana_data:/data:ro -v ../datahub-backups:/backup alpine tar -cf /backup/pre-upgrade-grafana_data.tar -C /data .
   ```
3. Keep the current file for a rollback and use the new one: `mv compose.yaml compose.old.yaml && mv compose.new.yaml compose.yaml`. If pinned, set the new version in `compose.override.yaml`. Then `docker compose pull`.
4. If `db.image` changed, upgrade the database. Step 1 leaves one of two cases:
   - **TimescaleDB version**: update the extension. `-X` because `ALTER EXTENSION` must be the session's first command.
     ```bash
     docker compose up -d --wait db
     docker compose exec db psql -X -c "ALTER EXTENSION timescaledb UPDATE;"
     ```
   - **Postgres major (`-pgN`)**: the new image starts an empty cluster for the new major; the old one stays in the volume for a rollback. Load the dump from step 2 into it:
     ```bash
     docker compose up -d --wait db
     docker compose cp ../datahub-backups/pre-upgrade.dump db:/tmp/pre-upgrade.dump
     docker compose exec db psql -X -c "SELECT timescaledb_pre_restore();"
     docker compose exec db sh -c 'pg_restore --exit-on-error -d "$PGDATABASE" /tmp/pre-upgrade.dump'
     docker compose exec db psql -X -c "SELECT timescaledb_post_restore();"
     ```
5. `docker compose up -d`. `docker compose logs --since 15m migrate` lists each migration it ran as `Applying: <file>`.
6. If `grafana.image` changed, check `docker compose logs grafana` for migration errors, open a few dashboards and test the Vallen DataHub data source under Connections → Data sources. Roll back now if anything is off: changes made on the new version are lost on rollback.

## Roll back

1. `docker compose stop server grafana`
2. If `compose.yaml` changed: `mv compose.old.yaml compose.yaml`. If pinned, set the previous version in `compose.override.yaml`. Then `docker compose pull`. Unpinned images tagged `main` can't go back: only TimescaleDB and Grafana roll back, and the newest server reapplies its migrations on start.
3. Postgres, by what the upgrade changed:
   - **Postgres major, old cluster still in the volume**: nothing to restore; the previous image uses the old cluster. Don't wipe the volume, even if a migration ran. Writes since the upgrade are lost.
   - **Postgres major, old cluster removed; TimescaleDB version; or a migration ran** (`Applying:` lines in upgrade step 5): [restore](./backup.md#restore-postgres) `pre-upgrade.dump` instead of `backup.dump`, with the previous image, without its final `docker compose up -d`.
   - **None of these**: nothing to restore.
4. If `grafana.image` changed: [restore the Grafana volume](./backup.md#restore-volumes) from `pre-upgrade-grafana_data.tar`, only its Grafana lines, without its final `docker compose up -d`.
5. `docker compose up -d --remove-orphans`

Before retrying a Postgres major upgrade, remove the new cluster: `docker compose exec db rm -rf /var/lib/postgresql/<new major>`. Otherwise the retry starts the stale cluster instead of an empty one.

## Cleanup after the rollback window

After a Postgres major upgrade, keep the old cluster until you've verified the new one, taken a fresh [backup](./backup.md#backup-postgres), and no longer need the old cluster for rollback. To reclaim disk space, run `docker compose exec db rm -rf /var/lib/postgresql/<old major>`. Replace `<old major>` with the previous major version, not the running one. This permanently deletes the old cluster.
