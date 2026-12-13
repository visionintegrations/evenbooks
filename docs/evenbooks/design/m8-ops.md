# M8-ops: backup/restore, GHCR images, install and upgrade docs

## Problem

Self-hosters need a way to take a consistent backup of everything that cannot be rebuilt, restore it (also into
differently named databases for a test restore), install the stack from published images, and upgrade with a rollback
path. Today there are no scripts, no published Evenbooks images and no install/upgrade docs.

QuickBooks Online parity: not applicable (QBO is SaaS). This is operator tooling only. No accounting rules change.

## What is backed up

| Data                                                        | Where                                                              | Backed up?                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------- |
| System DB (`SYSTEM_DB_NAME`, default `bigcapital_system`)   | MariaDB container (`mysql` service)                                | yes                                                            |
| Every tenant DB (`TENANT_DB_NAME_PERFIX` + organization id) | MariaDB container                                                  | yes                                                            |
| Uploaded files (attachments, logos)                         | S3 bucket in the `garage` service, volume `bigcapital_prod_garage` | yes, as a tar of the Garage volume                             |
| ClickHouse analytics totals                                 | `clickhouse` service                                               | no: derived from the ledger, rebuilt with `analytics:backfill` |
| Redis (queues, cache)                                       | `redis` service                                                    | no: transient                                                  |
| `.env` (secrets)                                            | host                                                               | no: back it up separately, in a secret store                   |

## Design

- `scripts/evenbooks/backup.py` (stdlib only) talks to Docker with the `docker` CLI. It finds the containers by compose
  labels (`com.docker.compose.project` + `.service`), so nothing depends on container names. It never writes to the DBs.
- **One consistent snapshot:** a single `mysqldump --single-transaction --databases <system> <tenant...>` run (all
  tables are InnoDB), so the system DB and every tenant DB come from the same point in time. The stream is split
  per database on the `-- Current Database:` markers; the `CREATE DATABASE`/`USE` lines are dropped and the dump
  header is repeated in each file, so each file can be loaded into a database of any name.
- The MariaDB root password is read inside the container (`$MYSQL_ROOT_PASSWORD`), so it never appears in host
  process arguments or in the archive.
- **Storage:** the Garage volume is tarred read-only by a throwaway container that reuses the local MariaDB image
  (no image pull). Garage keeps its metadata in SQLite, so by default the script stops `server` and `garage` around
  the volume copy and starts them again in a `finally` block (`--no-stop` opts out). The archive is written `0600`.
- `restore.py` refuses to restore into the live names while `server` or `garage` runs (only the separate
  `--allow-running` flag overrides it, with a warning; `--force` does not) and validates manifest volume names; a failed `--force` restore is recovered by re-running it.
- **Archive:** `evenbooks-backup-<UTC timestamp>.tar` holding `manifest.json`, `databases/<db>.sql.gz` and
  `storage/<volume>.tar.gz`. The manifest records format version, creation time, MariaDB version, server image and
  version, per-DB charset/collation, latest Knex migration, per-table row counts, and SHA-256 + size of every file.
  Row counts are counted from the dump stream itself (rows in each extended `INSERT`, strings stripped first), so
  they describe exactly the dumped snapshot even while users keep writing. (A first version counted with `COUNT(*)`
  after the dump; a sign-up during the live test made the system DB counts run ahead of the snapshot.)
- `scripts/evenbooks/restore.py` verifies every checksum before it touches anything, rejects unsafe member names,
  then checks every target DB: it refuses if any target already has tables unless `--force` (which drops and
  recreates it). `--target-prefix P` restores DB `x` as `Px` (and needs `--storage-volume` or `--skip-storage`
  so storage cannot land on the live volume by accident). After loading it compares row counts with the manifest.
  `--dry-run` prints the plan.

## Edge cases

- New tenants created during the backup: not in the DB list, so not in the snapshot (the list is read first).
- Tenant DB with zero tables (organization still building): dumped as an empty DB and restored as one.
- Routines/`ALTER DATABASE` lines name the DB: the name is removed so they apply to the target DB.
- Restoring storage into a non-empty volume: refused unless `--force`.

## Test plan

- Unit tests (`scripts/evenbooks/tests/test_backup_restore.py`, `python -m unittest`): dump splitting, name mapping,
  manifest checksum verification (tamper detection, unsafe member names), restore guard (refuses non-empty targets,
  `--force` drops), end-to-end archive round trip with a fake DB.
- Live: back up the shared stack, restore into `ebscratch_`-prefixed DBs and a scratch volume, compare row counts and
  `CHECKSUM TABLE` against the live DBs, then drop the scratch DBs and volume.

## Other deliverables

- `.github/workflows/release-images.yml`: builds `packages/server` and `packages/webapp` images and pushes them to GHCR
  on `v*` tags and manual dispatch, with OCI labels from `docker/metadata-action`. amd64 by default; arm64 is
  opt-in on manual dispatch because the QEMU build of native Node modules is slow. `packages/web` has no Dockerfile yet.
- `docs/evenbooks/INSTALL.md`, `docs/evenbooks/UPGRADE.md`.

Upstream files touched: none.
