"""Evenbooks backup: one consistent, checksummed archive of a docker-compose deployment.

Usage:
  python scripts/evenbooks/backup.py [--project evenbooks] [--output-dir /srv/backups] [--no-storage] [--no-stop]

What goes into evenbooks-backup-<UTC timestamp>.tar:
  manifest.json                versions, database list, per-table row counts, SHA-256 of every file
  databases/<db>.sql.gz        system DB and every tenant DB, from ONE `mysqldump --single-transaction` run
                               (one point in time); CREATE DATABASE/USE are stripped, so each file loads into
                               a database of any name (see restore.py --target-prefix)
  storage/<volume>.tar.gz      the Garage (S3) volume that holds uploaded files

Not included: ClickHouse (derived; rebuild with `node dist/cli.js analytics:backfill`), Redis (transient), `.env`
(back it up separately, it holds the secrets).

While the storage volume is copied, the compose `server` and `garage` containers are stopped (Garage keeps its
metadata in SQLite, which must not change mid-copy) and always started again afterwards; --no-stop skips that.
The archive is written with mode 0600: it holds every ledger and the users' password hashes.

It only reads: the databases are dumped through `docker exec` into the compose `mysql` service, using the root
password from that container's own environment (never passed on the host command line). Stdlib only.
"""
import argparse
import contextlib
import datetime as dt
import gzip
import hashlib
import io
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import backup_status  # noqa: E402

FORMAT = "evenbooks-backup"
FORMAT_VERSION = 1
CHUNK = 1024 * 1024
DB_NAME_RE = re.compile(r"^[A-Za-z0-9_]{1,64}$")
MEMBER_RE = re.compile(r"^(databases|storage)/[A-Za-z0-9_.-]+$")
VOLUME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$")  # Docker's volume-name rule


class BackupError(Exception):
    pass


# ---------------------------------------------------------------------------- dump splitting

_CURRENT_DB = re.compile(rb"^-- Current Database: `((?:[^`]|``)+)`\s*$")


def _strip_db_name(line, name):
    """Drop the lines that bind a dump to its database name, so it loads into any database."""
    quoted = b"`" + name.replace(b"`", b"``") + b"`"
    if line.startswith(b"CREATE DATABASE ") and quoted in line:
        return None
    if line.strip() == b"USE " + quoted + b";":
        return None
    if b"ALTER DATABASE " + quoted in line:  # emitted around routines; without a name it applies to the current DB
        return line.replace(b"ALTER DATABASE " + quoted, b"ALTER DATABASE")
    return line


_CREATE_TABLE = re.compile(rb"^CREATE TABLE `((?:[^`]|``)+)` \(")
_INSERT = re.compile(rb"^INSERT INTO `((?:[^`]|``)+)` VALUES ")
_SQL_STRING = re.compile(rb"'(?:[^'\\]|\\.)*'")


def _ident(raw):
    return raw.replace(b"``", b"`").decode("utf-8")


def count_insert_rows(values):
    """Rows in the VALUES part of a mysqldump extended INSERT. Outside quoted strings mysqldump writes only
    numbers, NULL and 0x... literals (--hex-blob), so every '(' left after removing strings starts a row."""
    return _SQL_STRING.sub(b"", values).count(b"(")


def split_dump(stream, open_out, counts=None):
    """Split a `mysqldump --databases` stream into one file per database.

    open_out(db_name) returns a writable binary file; it is closed when that database's section ends.
    The dump header (SET NAMES, FOREIGN_KEY_CHECKS=0, ...) is written at the top of every file.
    If counts is a dict, it is filled with {db: {table: rows}} counted from the dump itself, so the counts
    describe exactly the snapshot that was dumped (view stand-ins, `/*!50001 CREATE TABLE`, are skipped).
    Returns the database names in dump order.
    """
    header, names, out, current, tables = [], [], None, None, None
    for line in stream:
        m = _CURRENT_DB.match(line)
        if m:
            if out:
                out.close()
            current = m.group(1)
            name = _ident(current)
            names.append(name)
            tables = {}
            if counts is not None:
                counts[name] = tables
            out = open_out(name)
            out.writelines(header)
            out.write(line)
            continue
        if out is None:
            header.append(line)
            continue
        if counts is not None:
            m = _INSERT.match(line)
            if m:
                table = _ident(m.group(1))
                tables[table] = tables.get(table, 0) + count_insert_rows(line[m.end():])
            else:
                m = _CREATE_TABLE.match(line)
                if m:
                    tables.setdefault(_ident(m.group(1)), 0)
        line = _strip_db_name(line, current)
        if line is not None:
            out.write(line)
    if out:
        out.close()
    if not names:
        raise BackupError("the dump contains no '-- Current Database:' sections")
    return names


# ---------------------------------------------------------------------------- docker helpers


def _run(args, input=None, check=True):
    proc = subprocess.run(args, input=input, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if check and proc.returncode != 0:
        raise BackupError(f"{' '.join(args[:4])} ... failed ({proc.returncode}): {proc.stderr.decode(errors='replace')[-800:]}")
    return proc


def find_container(project, service):
    out = _run(["docker", "ps", "-q", "--filter", f"label=com.docker.compose.project={project}",
                "--filter", f"label=com.docker.compose.service={service}"]).stdout.decode().split()
    if not out:
        raise BackupError(f"no running container for service '{service}' in compose project '{project}'")
    return out[0]


def inspect(container):
    return json.loads(_run(["docker", "inspect", container]).stdout)[0]


def container_env(info):
    return dict(e.split("=", 1) for e in info["Config"].get("Env") or [] if "=" in e)


def quote_ident(name):
    if not DB_NAME_RE.match(name):
        raise BackupError(f"unsupported database name: {name!r}")
    return f"`{name}`"


def check_volume(name):
    if not isinstance(name, str) or not VOLUME_RE.match(name):
        raise BackupError(f"invalid volume name: {name!r}")
    return name


@contextlib.contextmanager
def services_stopped(containers, log=lambda msg: None):
    """Stop the given (service, container) pairs in order, and ALWAYS start the stopped ones again (in reverse
    order) when the block ends, whether it succeeded or failed.

    A container is recorded as stopped BEFORE `docker stop` runs: a Ctrl-C during the stop can still let the daemon
    finish it, and `docker start` on a running container is harmless. A Ctrl-C during the restarts does not skip
    them: the restarts finish first and the KeyboardInterrupt is raised afterwards."""
    stopped = []
    try:
        for service, container in containers:
            log(f"stopping {service} for the storage copy")
            stopped.append((service, container))
            _run(["docker", "stop", container])
        yield
    finally:
        failed, interrupted = [], False
        for service, container in reversed(stopped):
            log(f"starting {service}")
            for attempt in range(3):
                try:
                    proc = _run(["docker", "start", container], check=False)
                    if proc.returncode != 0:
                        failed.append(f"{service} ({container}): {proc.stderr.decode(errors='replace')[-300:]}")
                    break
                except KeyboardInterrupt:
                    interrupted = True
                    log(f"interrupted while starting {service}: finishing the restarts first")
            else:
                failed.append(f"{service} ({container}): interrupted")
        if failed:
            raise BackupError("could not start again, start them by hand: " + "; ".join(failed))
        if interrupted:
            raise KeyboardInterrupt


def quote_str(value):
    return "'" + value.replace("\\", "\\\\").replace("'", "''") + "'"


# The client binary is `mariadb` on new images and `mysql` on old ones (the compose image is MariaDB 10.2).
_CLIENT = 'MYSQL_PWD="${MARIADB_ROOT_PASSWORD:-$MYSQL_ROOT_PASSWORD}" exec "$(command -v mariadb || command -v mysql)" -uroot'
_DUMP = ('MYSQL_PWD="${MARIADB_ROOT_PASSWORD:-$MYSQL_ROOT_PASSWORD}" exec '
         '"$(command -v mariadb-dump || command -v mysqldump)" -uroot')


class DockerMysql:
    """The compose MariaDB/MySQL container, reached with `docker exec`."""

    def __init__(self, container):
        self.container = container

    def _sh(self, script):
        return ["docker", "exec", "-i", self.container, "sh", "-c", script]

    def query(self, sql):
        out = _run(self._sh(_CLIENT + " -N -B"), input=sql.encode()).stdout.decode()
        return [line.split("\t") for line in out.splitlines() if line]

    def version(self):
        return self.query("SELECT VERSION();")[0][0]

    def list_databases(self, system_db, tenant_prefix):
        like = tenant_prefix.replace("\\", "\\\\").replace("_", "\\_").replace("%", "\\%") + "%"
        rows = self.query("SELECT schema_name FROM information_schema.schemata WHERE schema_name = "
                          f"{quote_str(system_db)} OR schema_name LIKE {quote_str(like)} ORDER BY schema_name;")
        names = [r[0] for r in rows]
        tenants = [n for n in names if n.startswith(tenant_prefix) and n != system_db]
        return ([system_db] if system_db in names else []) + tenants

    def schema_info(self, dbs):
        rows = self.query("SELECT schema_name, default_character_set_name, default_collation_name "
                          "FROM information_schema.schemata;")
        info = {r[0]: (r[1], r[2]) for r in rows}
        return {d: info[d] for d in dbs}

    def _tables(self, dbs):
        if not dbs:
            return {}
        names = ",".join(quote_str(d) for d in dbs)
        rows = self.query("SELECT table_schema, table_name FROM information_schema.tables WHERE table_type = "
                          f"'BASE TABLE' AND table_schema IN ({names}) ORDER BY 1, 2;")
        tables = {d: [] for d in dbs}
        for schema, table in rows:
            tables[schema].append(table)
        return tables

    def table_counts(self, dbs):
        tables = self._tables(dbs)
        stmts = ["START TRANSACTION WITH CONSISTENT SNAPSHOT;"]
        for d, ts in tables.items():
            for t in ts:
                stmts.append(f"SELECT {quote_str(d)}, {quote_str(t)}, COUNT(*) FROM {quote_ident(d)}.`{t.replace('`', '``')}`;")
        stmts.append("COMMIT;")
        counts = {d: {} for d in dbs}
        if len(stmts) > 2:
            for d, t, n in self.query("\n".join(stmts)):
                counts[d][t] = int(n)
        return counts

    def latest_migrations(self, dbs):
        tables = self._tables(dbs)
        result = {d: None for d in dbs}
        stmts = [f"SELECT {quote_str(d)}, (SELECT name FROM {quote_ident(d)}.knex_migrations ORDER BY id DESC LIMIT 1);"
                 for d, ts in tables.items() if "knex_migrations" in ts]
        if stmts:
            for d, name in self.query("\n".join(stmts)):
                result[d] = None if name == "NULL" else name
        return result

    @contextlib.contextmanager
    def dump(self, dbs):
        names = " ".join(shlex.quote(quote_ident(d).strip("`")) for d in dbs)
        script = (_DUMP + " --single-transaction --quick --routines --triggers --events --hex-blob"
                  " --default-character-set=utf8mb4 --databases " + names)
        with tempfile.TemporaryFile() as err:
            proc = subprocess.Popen(self._sh(script), stdout=subprocess.PIPE, stderr=err)
            try:
                yield proc.stdout
            finally:
                proc.stdout.close()
                rc = proc.wait()
            if rc != 0:
                err.seek(0)
                raise BackupError(f"mysqldump failed ({rc}): {err.read().decode(errors='replace')[-800:]}")

    def table_count(self, name):
        rows = self.query(f"SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name = {quote_str(name)};"
                          f"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = {quote_str(name)};")
        return int(rows[1][0]) if int(rows[0][0]) else None

    def drop_database(self, name):
        self.query(f"DROP DATABASE {quote_ident(name)};")

    def create_database(self, name, charset, collation):
        if not (DB_NAME_RE.match(charset) and DB_NAME_RE.match(collation)):
            raise BackupError(f"unsupported charset/collation {charset}/{collation}")
        self.query(f"CREATE DATABASE {quote_ident(name)} CHARACTER SET {charset} COLLATE {collation};")

    def load(self, name, stream):
        with tempfile.TemporaryFile() as err:
            proc = subprocess.Popen(self._sh(_CLIENT + " " + shlex.quote(quote_ident(name).strip("`"))),
                                    stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=err)
            try:
                shutil.copyfileobj(stream, proc.stdin, CHUNK)
            finally:
                proc.stdin.close()
                rc = proc.wait()
            if rc != 0:
                err.seek(0)
                raise BackupError(f"loading {name} failed ({rc}): {err.read().decode(errors='replace')[-800:]}")


class DockerVolume:
    """A named Docker volume, read and written by a throwaway container (default: the local MariaDB image,
    which already has tar/find/sha256sum, so nothing is pulled)."""

    def __init__(self, helper_image):
        self.helper_image = helper_image

    def _run_in(self, volume, script, readonly, stdin=None, stdout=None):
        mount = f"{check_volume(volume)}:/data" + (":ro" if readonly else "")
        args = ["docker", "run", "--rm", "-i", "--user", "0", "-v", mount, "--entrypoint", "sh",
                self.helper_image, "-c", script]
        return subprocess.run(args, stdin=stdin, stdout=stdout or subprocess.PIPE, stderr=subprocess.PIPE)

    def export(self, volume, fileobj):
        proc = self._run_in(volume, "tar -C /data -czf - .", True, stdout=fileobj)
        if proc.returncode != 0:
            raise BackupError(f"tar of volume {volume} failed: {proc.stderr.decode(errors='replace')[-800:]}")

    def exists(self, volume):
        return _run(["docker", "volume", "inspect", volume], check=False).returncode == 0

    def is_empty(self, volume):
        if not self.exists(volume):
            return True
        proc = self._run_in(volume, "ls -A /data | head -n 1", True)
        return proc.returncode == 0 and not proc.stdout.strip()

    def restore(self, volume, stream, clear):
        _run(["docker", "volume", "create", check_volume(volume)])
        script = ("find /data -mindepth 1 -delete && " if clear else "") + "tar -C /data -xzf -"
        with tempfile.TemporaryFile() as tmp:
            shutil.copyfileobj(stream, tmp, CHUNK)
            tmp.seek(0)
            proc = self._run_in(volume, script, False, stdin=tmp)
        if proc.returncode != 0:
            raise BackupError(f"restoring volume {volume} failed: {proc.stderr.decode(errors='replace')[-800:]}")

    def checksums(self, volume):
        proc = self._run_in(volume, "cd /data && find . -type f -exec sha256sum {} +", True)
        if proc.returncode != 0:
            raise BackupError(f"checksumming volume {volume} failed: {proc.stderr.decode(errors='replace')[-800:]}")
        result = {}
        for line in proc.stdout.decode().splitlines():
            digest, path = line.split(None, 1)
            result[path.strip()[2:]] = digest
        return result


# ---------------------------------------------------------------------------- archive


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(CHUNK), b""):
            h.update(chunk)
    return h.hexdigest()


def tar_file_checksums(path):
    """SHA-256 of every regular file inside a .tar.gz, keyed by its path without the leading './'."""
    result = {}
    with tarfile.open(path, "r:gz") as tf:
        for m in tf:
            if m.isfile():
                h = hashlib.sha256()
                f = tf.extractfile(m)
                for chunk in iter(lambda: f.read(CHUNK), b""):
                    h.update(chunk)
                result[m.name[2:] if m.name.startswith("./") else m.name] = h.hexdigest()
    return result


def _archive_path(output_dir, now):
    """evenbooks-backup-<timestamp>.tar, with -1, -2, ... appended when a backup of the same second exists."""
    base = os.path.join(output_dir, f"evenbooks-backup-{now.strftime('%Y%m%dT%H%M%SZ')}")
    path, n = base + ".tar", 0
    while os.path.exists(path) or os.path.exists(path + ".partial"):
        n += 1
        path = f"{base}-{n}.tar"
    return path


def create_backup(db, output_dir, system_db, tenant_prefix, storage=None, storage_volumes=(), source=None,
                  now=None, log=lambda msg: None, quiesce=None):
    """Write evenbooks-backup-<timestamp>.tar into output_dir and return its path.

    quiesce, if given, is a context-manager factory entered around the storage volume copy (main() passes one
    that stops server and garage)."""
    now = now or dt.datetime.now(dt.timezone.utc)
    os.makedirs(output_dir, exist_ok=True)
    dbs = db.list_databases(system_db, tenant_prefix)
    if system_db not in dbs:
        raise BackupError(f"system database {system_db!r} not found")
    log(f"dumping {len(dbs)} databases ({len(dbs) - 1} tenants) in one snapshot")
    info = db.schema_info(dbs)
    work = tempfile.mkdtemp(prefix=".evenbooks-backup-", dir=output_dir)
    try:
        os.makedirs(os.path.join(work, "databases"))
        with db.dump(dbs) as stream:
            counts = {}
            names = split_dump(stream, lambda n: gzip.open(os.path.join(work, "databases", n + ".sql.gz"), "wb"),
                               counts)
        if names != dbs:
            raise BackupError(f"dump sections {names} do not match the requested databases")
        migrations = db.latest_migrations(dbs)
        entries = []
        for name in dbs:
            rel = f"databases/{name}.sql.gz"
            path = os.path.join(work, rel)
            entries.append({
                "name": name, "role": "system" if name == system_db else "tenant",
                "charset": info[name][0], "collation": info[name][1],
                "tables": len(counts[name]), "row_counts": counts[name], "latest_migration": migrations[name],
                "file": rel, "bytes": os.path.getsize(path), "sha256": sha256_file(path),
            })
        stored = []
        volumes = [check_volume(v) for v in storage_volumes] if storage else []
        with (quiesce() if quiesce and volumes else contextlib.nullcontext()):
            for volume in volumes:
                stored.append(_export_volume(storage, volume, work, log))
        manifest = {
            "format": FORMAT, "format_version": FORMAT_VERSION,
            "created_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "tool": {"python": sys.version.split()[0]},
            "mariadb_version": db.version(),
            "source": source or {},
            "system_db": system_db, "tenant_prefix": tenant_prefix,
            "databases": entries, "storage": stored,
            "not_included": ["clickhouse (derived: analytics:backfill)", "redis (transient)", ".env (secrets)"],
        }
        archive = _archive_path(output_dir, now)
        partial = archive + ".partial"
        fd = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
        os.chmod(partial, 0o600)  # the umask can only remove bits, but be explicit
        with os.fdopen(fd, "wb") as raw, tarfile.open(fileobj=raw, mode="w") as tf:
            data = json.dumps(manifest, indent=2, sort_keys=True).encode()
            ti = tarfile.TarInfo("manifest.json")
            ti.size, ti.mtime = len(data), int(now.timestamp())
            tf.addfile(ti, io.BytesIO(data))
            for e in entries + stored:
                tf.add(os.path.join(work, e["file"]), arcname=e["file"])
        os.replace(partial, archive)
        return archive
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _export_volume(storage, volume, work, log):
    rel = f"storage/{volume}.tar.gz"
    path = os.path.join(work, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    log(f"archiving volume {volume}")
    with open(path, "wb") as f:
        storage.export(volume, f)
    files = tar_file_checksums(path)
    return {"volume": volume, "file": rel, "bytes": os.path.getsize(path), "sha256": sha256_file(path),
            "file_count": len(files), "files": files}


def _source_info(project, mysql_info, server_container):
    src = {"compose_project": project, "mysql_image": mysql_info["Config"]["Image"]}
    if server_container:
        info = inspect(server_container)
        labels = info["Config"].get("Labels") or {}
        src.update(server_image=info["Config"]["Image"], server_image_id=info["Image"],
                   server_version=labels.get("org.opencontainers.image.version"),
                   server_revision=labels.get("org.opencontainers.image.revision"))
        proc = _run(["docker", "exec", server_container, "cat", "/app/packages/server/package.json"], check=False)
        if proc.returncode == 0:
            src["server_package_version"] = json.loads(proc.stdout).get("version")
    return src


def _optional_container(project, service):
    try:
        return find_container(project, service)
    except BackupError:
        return None


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--project", default=os.environ.get("COMPOSE_PROJECT_NAME") or "evenbooks",
                   help="docker compose project name (default: $COMPOSE_PROJECT_NAME, else evenbooks)")
    p.add_argument("--output-dir", default="backups",
                   help="where to write the archive (default: ./backups); use a directory outside the git checkout")
    p.add_argument("--mysql-container", help="override the container of the compose 'mysql' service")
    p.add_argument("--server-container", help="override the container of the compose 'server' service")
    p.add_argument("--system-db", help="default: MYSQL_DATABASE of the mysql container, else bigcapital_system")
    p.add_argument("--tenant-prefix", help="default: TENANT_DB_NAME_PERFIX of the server container, else bigcapital_tenant_")
    p.add_argument("--storage-volume", action="append", help="volume(s) with uploaded files (default: the garage service's volume)")
    p.add_argument("--no-storage", action="store_true", help="databases only")
    p.add_argument("--no-stop", action="store_true",
                   help="keep server and garage running while the storage volume is copied (Garage's SQLite "
                        "metadata may then be copied mid-write)")
    p.add_argument("--status-dir", help="where to write backup-status.json (default: $BACKUP_STATUS_DIR, else "
                                        "/var/lib/evenbooks/backup-status)")
    p.add_argument("--no-status", action="store_true", help="do not write the status file (offsite_backup.py does)")
    p.add_argument("--helper-image", help="image used to tar volumes (default: the mysql container's image)")
    a = p.parse_args(argv)
    if not a.no_status:  # "failed" until this run has fully succeeded (also covers crashes and kills)
        backup_status.write_status(False, None, a.status_dir)
    code = _main(a)
    if not a.no_status and code == 0:
        backup_status.write_status(True, _LAST.get("size"), a.status_dir)
    return code


_LAST = {}


def _main(a):
    _LAST.clear()
    try:
        mysql = a.mysql_container or find_container(a.project, "mysql")
        mysql_info = inspect(mysql)
        server = a.server_container
        if not server:
            try:
                server = find_container(a.project, "server")
            except BackupError:
                server = None
        server_env = container_env(inspect(server)) if server else {}
        system_db = a.system_db or container_env(mysql_info).get("MYSQL_DATABASE") or "bigcapital_system"
        tenant_prefix = a.tenant_prefix or server_env.get("TENANT_DB_NAME_PERFIX") or "bigcapital_tenant_"
        volumes, storage, quiesce = [], None, None
        log = lambda m: print(m, file=sys.stderr)  # noqa: E731
        if not a.no_storage:
            garage = _optional_container(a.project, "garage")
            if a.storage_volume:
                volumes = a.storage_volume
            elif garage:
                volumes = [m["Name"] for m in inspect(garage)["Mounts"]
                           if m.get("Type") == "volume" and m["Destination"] == "/var/lib/garage"]
            else:
                raise BackupError(f"no running container for service 'garage' in compose project '{a.project}' "
                                  "(pass --storage-volume or --no-storage)")
            storage = DockerVolume(a.helper_image or mysql_info["Config"]["Image"])
            if not a.no_stop:
                running = [(s, c) for s, c in (("server", server), ("garage", garage)) if c]
                quiesce = lambda: services_stopped(running, log)  # noqa: E731
        source = _source_info(a.project, mysql_info, server)
        archive = create_backup(DockerMysql(mysql), a.output_dir, system_db, tenant_prefix, storage, volumes,
                                source, log=log, quiesce=quiesce)
    except BackupError as e:
        print(f"backup failed: {e}", file=sys.stderr)
        return 1
    with tarfile.open(archive) as tf:
        manifest = json.load(tf.extractfile("manifest.json"))
    _LAST["size"] = os.path.getsize(archive)
    rows = sum(sum(d["row_counts"].values()) for d in manifest["databases"])
    print(f"{archive}: {len(manifest['databases'])} databases, {rows} rows, "
          f"{len(manifest['storage'])} storage volume(s), {os.path.getsize(archive)} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
