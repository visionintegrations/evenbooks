# Backups, upgrades and rollback

All commands run from the directory with the compose files and `.env` (see [`INSTALL.md`](INSTALL.md)). Shorthand:

```bash
DC="docker compose -f docker-compose.prod.yml -f docker-compose.evenbooks.yml"
```

## Backups

```bash
python3 scripts/evenbooks/backup.py --output-dir /srv/backups
```

This writes `evenbooks-backup-<UTC timestamp>.tar` (Python 3.9+, standard library only, talks to Docker through the
`docker` CLI). It contains:

- `databases/<db>.sql.gz`: the system database and every company (tenant) database, taken in **one**
  `mysqldump --single-transaction` run, so all databases come from the same moment. The server can stay up.
- `storage/<volume>.tar.gz`: the Garage volume with uploaded files. Garage keeps its metadata in SQLite; for a
  strictly consistent copy, stop it for the few seconds the backup takes (`$DC stop garage`, back up, `$DC start garage`).
- `manifest.json`: creation time, MariaDB version, server image and version, each database's charset, latest
  migration and per-table row counts, and the SHA-256 and size of every file.

Not included: `.env` (it holds your secrets: back it up separately, in a password manager or secret store), Redis
(transient queues and cache) and ClickHouse (derived from the ledger; rebuilt with `analytics:backfill`, see below).

Useful options: `--project` (compose project name; default `$COMPOSE_PROJECT_NAME`, else `evenbooks`. Compose names
the project after the directory, so pass it if you checked out into a directory with another name; the containers are found by their compose
labels, so this is all you need when one host runs several stacks), `--mysql-container` and `--server-container`
(name or ID, to bypass the label lookup), `--no-storage`, `--system-db` and `--tenant-prefix` (normally read from
the running containers). `restore.py` takes the same `--project` and `--mysql-container` options. A backup is read-only: it never writes to the databases.
It takes roughly a second per company database on MariaDB 10.2.

Copy backups off the host. A backup on the same disk as the database does not survive the disk.

The script never deletes old archives. Prune them yourself, e.g. keep 30 days with a second cron line:
`find /srv/backups -name 'evenbooks-backup-*.tar' -mtime +30 -delete`.

### Test your backups

A backup you have never restored is a hope, not a backup. Restore into renamed databases next to the live ones:

```bash
python3 scripts/evenbooks/restore.py /srv/backups/evenbooks-backup-20260101T020000Z.tar \
  --target-prefix restoretest_ --storage-volume restoretest_garage
```

Every database `X` is restored as `restoretest_X`, and the uploaded files go into the `restoretest_garage` volume.
The live data is not touched. The script checks every checksum before it starts and compares the restored row counts
and files with the manifest afterwards (`verify: OK`; exit code 2 on a difference). Clean up afterwards:

```bash
$DC exec mysql sh -c \
  'for d in $(MYSQL_PWD=$MYSQL_ROOT_PASSWORD mysql -uroot -N -e "SHOW DATABASES LIKE \"restoretest\\_%\""); do
     MYSQL_PWD=$MYSQL_ROOT_PASSWORD mysql -uroot -e "DROP DATABASE \`$d\`"; done'
docker volume rm restoretest_garage
```

The manifest's row counts are counted from the dump itself, so they describe exactly the backed-up snapshot even
when people kept working during the backup. Any difference after a restore means the restore is incomplete.

## Upgrading

Migrations are not run by the server process itself. The `database_migration` service runs them from the server
image: first the system database (`system:migrate:latest`), then every company database (`tenants:migrate:latest`).
It runs whenever you start the stack with `up`, and you should run it explicitly after every image change.
New companies are migrated when they are created.

1. **Read the release notes** for the version you are moving to, including every version you skip.
2. **Back up** (see above) and copy the archive off the host. Note the image tags you are running now:
   `grep EVENBOOKS_ .env`.
3. **Update the compose files** to the new release, so `docker/` and the compose files match the images:
   `git fetch --tags && git checkout v1.1.0`. Compare `.env.example` with your `.env` for new variables.
4. **Point `.env` at the new images** and pull them:

   ```bash
   EVENBOOKS_SERVER_IMAGE=ghcr.io/visionintegrations/evenbooks-server:1.1.0
   EVENBOOKS_WEBAPP_IMAGE=ghcr.io/visionintegrations/evenbooks-webapp:1.1.0
   ```

   ```bash
   $DC pull server webapp
   ```

5. **Migrate, then restart the app:**

   ```bash
   $DC stop server webapp                 # no writes while the schema changes
   $DC run --rm database_migration        # system DB, then every company DB
   $DC up -d server webapp proxy
   ```

   Read the migration output. Each company prints `Batch N run: M migrations` or `Already up to date`. If any
   company fails, stop here and roll back.

6. **Check:** `$DC ps` shows the server `(healthy)`; sign in and open a few reports.

Do not recreate `mysql` or `redis` during an upgrade, and never start the `auto-update` service.

## Rolling back

Database migrations change the schema of every company. Running an older server against a newer schema is not
supported, so a rollback restores the backup taken in step 2 of the upgrade. Anything entered after that backup is
lost, so decide quickly.

1. Stop everything that writes:

   ```bash
   $DC stop server webapp garage
   ```

2. Put the old image tags back in `.env` and check out the old release: `git checkout v1.0.0`.
3. Restore over the live databases and the Garage volume (`--force` drops and recreates each database and empties the
   volume first; without it the script refuses to touch databases that have tables):

   ```bash
   python3 scripts/evenbooks/restore.py /srv/backups/evenbooks-backup-<timestamp>.tar --force
   ```

   Use `--dry-run` first to see the plan. Use `--skip-storage` to keep the current uploaded files.

4. Start the old version and rebuild the analytics store from the restored ledgers:

   ```bash
   $DC up -d garage server webapp proxy
   $DC exec server node packages/server/dist/cli.js analytics:backfill     # only if CLICKHOUSE_ENABLED=true
   ```

Companies created after the backup are not in the restored system database. Their databases stay on the server,
unused; drop them once you are sure you do not need them.

The engine also has `system:migrate:rollback` and `tenants:migrate:rollback` commands that undo the last migration
batch. Use them only when the release notes say a migration is safe to reverse; restoring the backup is the
supported path.

## Moving to a new server

Install the same release on the new host (`INSTALL.md`, steps 1 to 4), copy `.env` (the secrets must match, or
signed-in sessions and 2FA secrets will not work), then restore the archive with `restore.py` (the databases are
empty apart from the system database the first start created, so add `--force`) and start the stack.
