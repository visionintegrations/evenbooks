# Backups, upgrades and rollback

All commands run from the directory with the compose files and `.env` (see [`INSTALL.md`](INSTALL.md)). Shorthand:

```bash
DC="docker compose -f docker-compose.prod.yml -f docker-compose.evenbooks.yml"
```

## Backups

```bash
python3 scripts/evenbooks/backup.py --output-dir /srv/backups
```

Always pass an `--output-dir` outside the git checkout (here `/srv/backups`, next to `/srv/evenbooks`): an archive
holds every ledger plus password hashes and 2FA secrets, and is written with mode `0600`. Two backups in the same
second get `-1`, `-2`, ... suffixes instead of overwriting each other.

This writes `evenbooks-backup-<UTC timestamp>.tar` (Python 3.9+, standard library only, talks to Docker through the
`docker` CLI). It contains:

- `databases/<db>.sql.gz`: the system database and every company (tenant) database, taken in **one**
  `mysqldump --single-transaction` run, so all databases come from the same moment. The server can stay up.
- `storage/<volume>.tar.gz`: the Garage volume with uploaded files. Garage keeps its metadata in SQLite, which must
  not change during the copy, so **the script stops `server` and `garage` while it copies the volume** (usually a few
  seconds; the app is unavailable meanwhile) and always starts them again afterwards, also when the copy fails. If a
  restart ever fails, the script says so and exits non-zero: start them with `$DC start garage server`.
  `--no-stop` keeps them running, at the risk of a torn metadata copy; use it only when you cannot afford the pause.
- **Databases and files are captured moments apart.** The database dump runs first, with the server still up; the
  server is stopped only around the file copy that follows. An upload in that gap leaves a file no row points to
  (harmless). A delete in that gap leaves a row that points to a file missing from the archive. The gap is
  usually a few seconds; for a quiet backup, run it when nobody is using the app (e.g. the nightly cron below).
- `manifest.json`: creation time, MariaDB version, server image and version, each database's charset, latest
  migration and per-table row counts, and the SHA-256 and size of every file.

Not included: `.env` (it holds your secrets: back it up separately, in a password manager or secret store), Redis
(transient queues and cache) and ClickHouse (derived from the ledger; rebuilt with `analytics:backfill`, see below).

Useful options: `--project` (compose project name; default `$COMPOSE_PROJECT_NAME`, else `evenbooks`. Compose names
the project after the directory, so pass it if you checked out into a directory with another name; the containers are found by their compose
labels, so this is all you need when one host runs several stacks), `--mysql-container` and `--server-container`
(name or ID, to bypass the label lookup), `--no-storage`, `--no-stop`, `--system-db` and `--tenant-prefix` (normally read from
the running containers). `restore.py` takes the same `--project` and `--mysql-container` options. A backup never
writes to the databases.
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
2. **Back up** and copy the archive off the host. The script stops `server` and `garage` for the storage copy and
   starts them again (do not pass `--no-stop` here: this backup is your only rollback):

   ```bash
   python3 scripts/evenbooks/backup.py --output-dir /srv/backups
   ```

   Note the image tags you are running now: `grep EVENBOOKS_ .env`.

3. **Update the compose files** to the new release, so `docker/` and the compose files match the images:
   `git fetch --tags && git checkout v1.1.0`. Compare `.env.example` with your `.env` for new variables.
4. **Point `.env` at the new images** and pull them:

   ```bash
   EVENBOOKS_SERVER_IMAGE=ghcr.io/visionintegrations/evenbooks-server:1.1.0
   EVENBOOKS_WEB_IMAGE=ghcr.io/visionintegrations/evenbooks-web:1.1.0
   EVENBOOKS_WEBAPP_IMAGE=ghcr.io/visionintegrations/evenbooks-webapp:1.1.0
   ```

   ```bash
   $DC pull server web webapp
   ```

   Move the compose files and all three images together. `EVENBOOKS_WEB_IMAGE` is new in the release that adds the
   web app: add it to `.env` (or set `EVENBOOKS_VERSION`, which the three image defaults use). The compose overlay
   no longer defaults to local `evenbooks/*:dev` images: if you build your own, set all three variables. Its
   default tag, `1.0.0`, can be pulled only once that release is published; until then set `EVENBOOKS_VERSION` or
   the `EVENBOOKS_*_IMAGE` variables to an existing tag or to locally built images.

5. **Migrate, then restart the app:**

   ```bash
   $DC stop server webapp                 # no writes while the schema changes
   $DC run --rm database_migration        # system DB, then every company DB
   $DC up -d server webapp web proxy
   ```

   Read the migration output. Each company prints `Batch N run: M migrations` or `Already up to date`. If any
   company fails, stop here and roll back.

6. **Check:** `$DC ps` shows the server `(healthy)`; sign in and open a few reports.

**Web app at `/`, classic at `/classic` (the release that switches port 80).** Envoy now serves the web app at
`BASE_URL` and the classic app at `BASE_URL/classic`, and the classic image is built for `/classic/`. The proxy now
needs `web`, so `up -d ... proxy` starts it. Old links keep working: password reset, invitation and email
confirmation links open the web app; `/payment/...`, `/preferences/...` and `/items/...` redirect to
`/classic/...`; the Google sign-in return page and `/preferences/security` open the web app. Bookmarks to other classic pages open the web app at the same path. Unset
`OB_PORTAL_BASE_URL` if you set it to reach the old preview port 8080, which is gone. To roll back only this switch,
put the previous release's compose files, `docker/envoy/envoy.yaml` and classic image back and run
`$DC up -d webapp proxy`; no data changes.

**New secrets by release.** Compare `.env.example` with your `.env` at every upgrade. The 1099 tracking release adds
`TAX_ID_ENCRYPTION_KEY` (`openssl rand -base64 32`). Set it before anyone enters vendor tax IDs: without it the server
refuses to store them. Never rotate it once IDs are stored, and keep a copy with your backups (the backup archive
does not contain `.env`, and encrypted IDs cannot be read without the key).

**Credits used beyond their total (credits release).** Before this release a credit memo or vendor credit with a
header discount or a negative adjustment could be applied or refunded up to its line subtotal, which is more than it
took off A/R or A/P. The upgrade changes no stored data. From this release the remaining credit is the posted total
(after discount, adjustment and sales tax), so such a credit shows 0 remaining and cannot be used further. To find
credits already over-used, run the invariant script against the upgraded stack
(`python scripts/evenbooks/accounting_invariants.py <api_base>`): the read-only check `p4_credit_never_over_used`
lists every credit memo and vendor credit whose refunds plus applications exceed its total, with number, total, used
and excess. For each one:

- Excess application: unapply it from the invoice or bill, then apply no more than the remaining credit.
- Excess refund: void the refund and record a refund for the correct amount.
- If the document is in a closed period, use the closing-date override that voiding already requires.
- Then compare the customer's or vendor's balance with their statement, and run the script again until the check
  passes.

Do not recreate `mysql` or `redis` during an upgrade, and never start the `auto-update` service.

**Google sign-in in the new web app (G37).** If you set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, point the
redirects at the new web app (replace the host with yours):

```bash
GOOGLE_CALLBACK_URL=https://books.example.com/api/auth/google/callback       # unchanged; the Google console URI
GOOGLE_AUTH_SUCCESS_REDIRECT_URL=https://books.example.com/auth/google/callback
GOOGLE_AUTH_FAILURE_REDIRECT_URL=https://books.example.com/auth/login
```

The "Authorized redirect URI" in the Google console stays `<host>/api/auth/google/callback`. Run `$DC up -d server` after
changing them. The sign-in page shows "Sign in with Google" only when both Google settings are set.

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

   Use `--dry-run` first to see the plan. Use `--skip-storage` to keep the current uploaded files. Without
   `--target-prefix`, the script refuses while `server` or `garage` is running, even with `--force`: stop them
   first as in step 1. (A separate `--allow-running` flag overrides this check; do not use it here.)

   **If the restore fails partway** (disk full, a container restarted), some databases are already replaced and
   others are dropped or not yet loaded. Fix the cause and **re-run the same command with `--force`**: it drops and
   reloads every database and the volume again from the archive. Do not start the server until a run ends with
   `verify: OK`.

4. Start the old version and rebuild the analytics store from the restored ledgers:

   ```bash
   $DC up -d garage server webapp web proxy
   $DC exec server node packages/server/dist/cli.js analytics:backfill     # only if CLICKHOUSE_ENABLED=true
   ```

Companies created after the backup are not in the restored system database. Their databases stay on the server,
unused; drop them once you are sure you do not need them.

The engine also has `system:migrate:rollback` and `tenants:migrate:rollback` commands that undo the last migration
batch. Use them only when the release notes say a migration is safe to reverse; restoring the backup is the
supported path.

## Moving to a new server

Install the same release on the new host (`INSTALL.md`, steps 1 to 4), copy `.env` (the secrets must match, or
signed-in sessions and 2FA secrets will not work), then stop everything that writes and restore the archive (the
databases are empty apart from the system database the first start created, so add `--force`):

```bash
$DC stop server webapp garage
python3 scripts/evenbooks/restore.py /srv/backups/evenbooks-backup-<timestamp>.tar --force
$DC up -d garage server webapp web proxy
```

If the restore fails partway, re-run the same command with `--force` (see "Rolling back").
