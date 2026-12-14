# Backup & restore

Run the commands on the DataHub host, in the folder with [`compose.yaml`](./install.md).

- Backups go to `../datahub-backups`, outside the folder, so deleting the folder keeps them. Create it once: `mkdir ../datahub-backups`.
- Also keep `.env`, `compose.yaml` and `compose.override.yaml`: the Grafana data is unreadable without its secret key, and restores need the image versions of `compose.yaml`. The backups hold the token hashes and Grafana's encrypted secrets, so store them like `.env`.

| Method                          | Covers               | Downtime                                               | Use when                                                        |
| ------------------------------- | -------------------- | ------------------------------------------------------ | --------------------------------------------------------------- |
| [Volume copy](#volume-copy)     | Postgres and Grafana | Stack, while copying                                   | Default, works on any host                                      |
| [Snapshot](#snapshot)           | Whole disk           | Stack, unless the snapshot is atomic (ZFS, Btrfs, LVM) | The host or provider takes disk snapshots (ZFS, LVM, VM, cloud) |
| [Postgres dump](#postgres-dump) | Postgres only        | None                                                   | No downtime allowed; Grafana still needs a volume copy          |

## Volume copy

A volume copy packs the Postgres and Grafana data into one file each. Restore it on this or another host.

### Backup {#backup-volumes}

```bash
docker compose stop
docker run --rm -v datahub_db_data:/data:ro -v ../datahub-backups:/backup alpine tar -cf /backup/db_data.tar -C /data .
docker run --rm -v datahub_grafana_data:/data:ro -v ../datahub-backups:/backup alpine tar -cf /backup/grafana_data.tar -C /data .
docker compose start
```

### Restore {#restore-volumes}

To restore only Postgres or Grafana, skip the other's lines. Restore Grafana only under the same `GF_SECURITY_SECRET_KEY`.

```bash
docker compose down
docker volume rm datahub_db_data
docker volume rm datahub_grafana_data
docker compose create
docker run --rm -v datahub_db_data:/data -v ../datahub-backups:/backup alpine tar -xf /backup/db_data.tar -C /data
docker run --rm -v datahub_grafana_data:/data -v ../datahub-backups:/backup alpine tar -xf /backup/grafana_data.tar -C /data
docker compose up -d
```

## Snapshot

A snapshot is a copy of the whole disk, made by your host or provider. Restoring it rolls back the whole disk.

Stop the stack or power off the server, snapshot the disk or filesystem, then start again:

```bash
docker compose stop
# take the snapshot
docker compose start
```

The snapshot must include Docker's data folder (`docker info | grep 'Root Dir'`). Provider snapshots may skip attached disks, Hetzner's do.

Snapshots of a running stack are safe only if they're atomic, like ZFS, Btrfs or LVM snapshots: the services then recover as after a power cut. Provider snapshots of a running server may not be atomic (Hetzner doesn't guarantee it). Never copy the volumes of a running stack with `tar`, `rsync` or `cp`: the copy can be corrupt.

## Postgres dump

Databases, tables, data and tokens, without stopping Postgres. Back up Grafana with a [volume copy](#backup-volumes) of `grafana_data` only; Grafana stops for a few seconds.

### Backup {#backup-postgres}

```bash
docker compose exec db pg_dump -Fc -f /tmp/backup.dump
docker compose cp db:/tmp/backup.dump ../datahub-backups/backup.dump
```

Data written after the dump isn't in it. If that matters, stop the server first (`docker compose stop server`) and start it afterwards (`docker compose start server`). The warning about circular foreign keys on `continuous_agg` is harmless.

### Restore {#restore-postgres}

The target must be an empty database on the dump's TimescaleDB version; otherwise `timescaledb_post_restore()` fails and leaves partial data. To replace the current data, wipe the volume and start only db (the full stack would create the schema):

```bash
docker compose down
docker volume rm datahub_db_data
docker compose up -d --wait db
```

Then restore and start the stack:

```bash
docker compose cp ../datahub-backups/backup.dump db:/tmp/backup.dump
docker compose exec db psql -X -c "SELECT timescaledb_pre_restore();"
docker compose exec db sh -c 'pg_restore --exit-on-error -d "$PGDATABASE" /tmp/backup.dump'
docker compose exec db psql -X -c "SELECT timescaledb_post_restore();"
docker compose up -d
```

Don't add `-j`: parallel restore breaks the TimescaleDB catalogs.
