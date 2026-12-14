"""Evenbooks restore: load an archive made by backup.py back into a docker-compose deployment.

Usage:
  python scripts/evenbooks/restore.py ARCHIVE [--project evenbooks] [--target-prefix P] [--force]
                                      [--allow-running] [--storage-volume NAME | --skip-storage] [--dry-run] [--no-verify]

Safety:
  * Every file's SHA-256 is checked against manifest.json before anything is changed.
  * A target database that already has tables is never touched unless --force (which drops and recreates it).
    All targets are checked first, so a refusal changes nothing. The same applies to the storage volume.
  * --target-prefix P restores database X as PX (e.g. a test restore next to the live data). It then requires
    --storage-volume or --skip-storage, so uploaded files never land on the live volume by accident.
  * Afterwards the restored row counts are compared with the counts recorded in the manifest (exit code 2 on a
    difference) and restored storage files are compared with their recorded checksums.

  * Restoring into the live databases (no --target-prefix) is refused while the compose `server` or `garage`
    containers are running: stop them first (`docker compose ... stop server webapp garage`). --force does NOT
    override this; only the separate --allow-running flag does (with a warning).
  * If a --force restore fails partway, some databases are replaced and others are not: fix the cause and re-run
    the same command with --force. It drops and reloads every database and the volume again.
"""
import argparse
import gzip
import hashlib
import json
import os
import re
import sys
import tarfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from backup import (CHUNK, DB_NAME_RE, FORMAT, FORMAT_VERSION, MEMBER_RE, VOLUME_RE, BackupError,  # noqa: E402
                    DockerMysql, DockerVolume, find_container, inspect)

PREFIX_RE = re.compile(r"^[A-Za-z0-9_]*$")


def target_name(name, prefix):
    if not PREFIX_RE.match(prefix or ""):
        raise BackupError(f"--target-prefix may only contain letters, digits and '_': {prefix!r}")
    target = (prefix or "") + name
    if not DB_NAME_RE.match(target):
        raise BackupError(f"target database name {target!r} is invalid or longer than 64 characters")
    return target


def _read_manifest(tf):
    try:
        manifest = json.load(tf.extractfile("manifest.json"))
    except (KeyError, ValueError) as e:
        raise BackupError(f"archive has no readable manifest.json: {e}")
    if manifest.get("format") != FORMAT or manifest.get("format_version") != FORMAT_VERSION:
        raise BackupError(f"unsupported archive format {manifest.get('format')} v{manifest.get('format_version')}")
    for entry in manifest["databases"] + manifest.get("storage", []):
        if not MEMBER_RE.match(entry.get("file", "")) or ".." in entry["file"]:
            raise BackupError(f"unsafe file name in manifest: {entry.get('file')!r}")
    for entry in manifest.get("storage", []):
        if not isinstance(entry.get("volume"), str) or not VOLUME_RE.match(entry["volume"]):
            raise BackupError(f"invalid volume name in manifest: {entry.get('volume')!r}")
    return manifest


def _verify_checksums(tf, manifest, entries):
    for entry in entries:
        try:
            f = tf.extractfile(entry["file"])
        except KeyError:
            f = None
        if f is None:
            raise BackupError(f"{entry['file']} listed in the manifest is missing from the archive")
        h, size = hashlib.sha256(), 0
        for chunk in iter(lambda: f.read(CHUNK), b""):
            h.update(chunk)
            size += len(chunk)
        if h.hexdigest() != entry["sha256"] or size != entry["bytes"]:
            raise BackupError(f"checksum mismatch for {entry['file']}: the archive is damaged or was modified")


RECOVERY_HINT = ("The restore stopped partway: some databases may already be replaced and others dropped or not "
                 "yet loaded. Fix the cause, then re-run the same command with --force (it drops and reloads "
                 "every target again).")


def restore(archive, db, target_prefix="", force=False, storage=None, storage_volume=None, skip_storage=False,
            verify=True, dry_run=False, log=lambda msg: None, running_services=(), allow_running=False):
    """Restore archive into db (and storage). Returns a report dict; raises BackupError before any change
    when the archive is bad, a target is not empty, or (restoring into the live names) running_services lists
    running server/garage containers. force overrides the non-empty check, allow_running the running check."""
    if storage_volume is not None and not VOLUME_RE.match(storage_volume):
        raise BackupError(f"invalid --storage-volume name: {storage_volume!r}")
    if running_services and not target_prefix:
        msg = (f"{', '.join(running_services)} still running; stop them before restoring over live data "
               "(docker compose ... stop server webapp garage)")
        if not allow_running:  # also in a dry run, so the preview shows the refusal the real run would hit
            raise BackupError(msg + ", or pass --allow-running")
        log(f"WARNING: {msg}")
    with tarfile.open(archive) as tf:
        manifest = _read_manifest(tf)
        stored = [] if skip_storage else manifest.get("storage", [])
        if stored and target_prefix and not storage_volume:
            raise BackupError("--target-prefix needs --storage-volume NAME or --skip-storage, "
                              "so uploaded files do not overwrite the live volume")
        if len(stored) > 1 and storage_volume:
            raise BackupError("--storage-volume works with single-volume archives only")
        if stored and storage is None:
            raise BackupError("the archive has storage volumes but no storage backend was given")
        _verify_checksums(tf, manifest, manifest["databases"] + stored)
        log(f"checksums OK for {len(manifest['databases'])} databases and {len(stored)} storage volume(s)")

        plan, conflicts = [], []
        for entry in manifest["databases"]:
            target = target_name(entry["name"], target_prefix)
            tables = db.table_count(target)
            action = "create" if tables is None else "reuse-empty" if tables == 0 else "replace" if force else None
            if action is None:
                conflicts.append(f"{target} ({tables} tables)")
            plan.append({"source": entry["name"], "target": target, "action": action})
        volume_plan = []
        for entry in stored:
            volume = storage_volume or entry["volume"]
            empty = storage.is_empty(volume)
            if not empty and not force:
                conflicts.append(f"volume {volume} (not empty)")
            volume_plan.append({"source": entry["volume"], "target": volume, "clear": not empty})
        if conflicts:
            raise BackupError("refusing to overwrite non-empty targets (use --force to replace them): "
                              + ", ".join(conflicts))
        report = {"ok": True, "plan": plan, "storage_plan": volume_plan, "mismatches": [], "storage_mismatches": []}
        if dry_run:
            return report

        try:
            for entry, step in zip(manifest["databases"], plan):
                if step["action"] == "replace":
                    db.drop_database(step["target"])
                if step["action"] != "reuse-empty":
                    db.create_database(step["target"], entry["charset"], entry["collation"])
                log(f"loading {entry['name']} -> {step['target']}")
                with gzip.open(tf.extractfile(entry["file"])) as sql:
                    db.load(step["target"], sql)
            for entry, step in zip(stored, volume_plan):
                log(f"restoring volume {entry['volume']} -> {step['target']}")
                storage.restore(step["target"], tf.extractfile(entry["file"]), clear=step["clear"])
        except BackupError as e:
            raise BackupError(f"{e}\n{RECOVERY_HINT}") from e
        except BaseException:
            # KeyboardInterrupt, OSError, a corrupt gzip stream (zlib.error, EOFError, gzip.BadGzipFile), ...:
            # the targets may be half replaced too, so say how to recover before passing the error on unchanged.
            log(f"restore interrupted: {RECOVERY_HINT}")
            raise

    if verify:
        actual = db.table_counts([s["target"] for s in plan])
        for entry, step in zip(manifest["databases"], plan):
            got = actual.get(step["target"], {})
            for table in sorted(set(entry["row_counts"]) | set(got)):
                expected, real = entry["row_counts"].get(table), got.get(table)
                if expected != real:
                    report["mismatches"].append({"database": entry["name"], "table": table,
                                                 "expected": expected, "actual": real})
        for entry, step in zip(stored, volume_plan):
            files = storage.checksums(step["target"])
            for path in sorted(set(entry["files"]) | set(files)):
                if entry["files"].get(path) != files.get(path):
                    report["storage_mismatches"].append({"volume": step["target"], "file": path})
        report["ok"] = not report["mismatches"] and not report["storage_mismatches"]
    return report


def running_services(project, services=("server", "garage")):
    """The compose services of this project that have a running container."""
    found = []
    for service in services:
        try:
            find_container(project, service)
            found.append(service)
        except BackupError:
            pass
    return found


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("archive")
    p.add_argument("--project", default=os.environ.get("COMPOSE_PROJECT_NAME") or "evenbooks",
                   help="docker compose project name (default: $COMPOSE_PROJECT_NAME, else evenbooks)")
    p.add_argument("--mysql-container", help="override the container of the compose 'mysql' service")
    p.add_argument("--target-prefix", default="", help="restore database X as <prefix>X")
    p.add_argument("--force", action="store_true",
                   help="drop and replace non-empty target databases/volume")
    p.add_argument("--allow-running", action="store_true",
                   help="restore into the live databases even while server/garage run (not recommended)")
    p.add_argument("--storage-volume", help="restore uploaded files into this volume instead of the original one")
    p.add_argument("--skip-storage", action="store_true", help="restore databases only")
    p.add_argument("--helper-image", help="image used to write volumes (default: the mysql container's image)")
    p.add_argument("--dry-run", action="store_true", help="verify the archive and print the plan, change nothing")
    p.add_argument("--no-verify", action="store_true", help="skip the post-restore row-count/checksum comparison")
    a = p.parse_args(argv)
    try:
        mysql = a.mysql_container or find_container(a.project, "mysql")
        storage = DockerVolume(a.helper_image or inspect(mysql)["Config"]["Image"])
        report = restore(a.archive, DockerMysql(mysql), a.target_prefix, a.force, storage, a.storage_volume,
                         a.skip_storage, not a.no_verify, a.dry_run, log=lambda m: print(m, file=sys.stderr),
                         running_services=running_services(a.project), allow_running=a.allow_running)
    except BackupError as e:
        print(f"restore failed: {e}", file=sys.stderr)
        return 1
    for step in report["plan"]:
        print(f"{step['action']:<12} {step['source']} -> {step['target']}")
    for step in report["storage_plan"]:
        print(f"{'volume':<12} {step['source']} -> {step['target']}")
    if a.dry_run:
        print("dry run: nothing changed")
        return 0
    for m in report["mismatches"]:
        print(f"ROW COUNT MISMATCH {m['database']}.{m['table']}: manifest {m['expected']}, restored {m['actual']}")
    for m in report["storage_mismatches"]:
        print(f"STORAGE MISMATCH {m['volume']}: {m['file']}")
    if not a.no_verify:
        print("verify: OK" if report["ok"] else "verify: FAILED: the restored data differs from the backup")
    return 0 if report["ok"] else 2


if __name__ == "__main__":
    sys.exit(main())
