"""Unit tests for scripts/evenbooks/backup.py and restore.py (no Docker needed).

Run: python -m unittest discover -s scripts/evenbooks/tests
"""
import contextlib
import datetime as dt
import gzip
import io
import json
import os
import re
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import backup  # noqa: E402
import restore  # noqa: E402

HEADER = (
    b"-- MySQL dump 10.16  Distrib 10.2.44-MariaDB\n"
    b"/*!40101 SET NAMES utf8mb4 */;\n"
    b"/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;\n"
)
FOOTER = b"/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;\n-- Dump completed\n"


def render_dump(data):
    """Render a multi-database dump the way `mysqldump --databases` lays it out."""
    out = [HEADER]
    for db, tables in data.items():
        out.append(b"\n--\n-- Current Database: `%s`\n--\n\n" % db.encode())
        out.append(b"CREATE DATABASE /*!32312 IF NOT EXISTS*/ `%s` /*!40100 DEFAULT CHARACTER SET latin1 */;\n\n" % db.encode())
        out.append(b"USE `%s`;\n" % db.encode())
        for table, rows in tables.items():
            out.append(b"CREATE TABLE `%s` (`id` int);\n" % table.encode())
            for r in rows:
                out.append(b"INSERT INTO `%s` VALUES (%d);\n" % (table.encode(), r))
        out.append(b"/*!50003 ALTER DATABASE `%s` CHARACTER SET latin1 */ ;\n" % db.encode())
    out.append(FOOTER)
    return b"".join(out)


class FakeDb:
    """In-memory stand-in for backup.DockerMysql."""

    def __init__(self, data=None):
        self.data = {k: dict(v) for k, v in (data or {}).items()}
        self.meta = {k: ("latin1", "latin1_swedish_ci") for k in self.data}
        self.dropped = []

    def version(self):
        return "10.2.44-MariaDB"

    def list_databases(self, system_db, tenant_prefix):
        names = sorted(n for n in self.data if n.startswith(tenant_prefix))
        return ([system_db] if system_db in self.data else []) + names

    def schema_info(self, dbs):
        return {d: self.meta[d] for d in dbs}

    def table_counts(self, dbs):
        return {d: {t: len(r) for t, r in self.data[d].items()} for d in dbs}

    def latest_migrations(self, dbs):
        return {d: ("20260101000000_x.js" if "knex_migrations" in self.data[d] else None) for d in dbs}

    @contextlib.contextmanager
    def dump(self, dbs):
        yield io.BytesIO(render_dump({d: self.data[d] for d in dbs}))

    def table_count(self, name):
        return len(self.data[name]) if name in self.data else None

    def drop_database(self, name):
        self.dropped.append(name)
        self.data.pop(name, None)

    def create_database(self, name, charset, collation):
        assert name not in self.data
        self.data[name] = {}
        self.meta[name] = (charset, collation)

    def load(self, name, stream):
        sql = stream.read()
        assert b"CREATE DATABASE" not in sql and b"USE `" not in sql, "dump still names a database"
        for m in re.finditer(rb"CREATE TABLE `([^`]+)`", sql):
            self.data[name][m.group(1).decode()] = []
        for m in re.finditer(rb"INSERT INTO `([^`]+)` VALUES \((\d+)\)", sql):
            self.data[name][m.group(1).decode()].append(int(m.group(2)))


SAMPLE = {
    "bigcapital_system": {"users": [1, 2], "tenants": [1, 2], "knex_migrations": [1]},
    "bigcapital_tenant_aaa": {"accounts": [1, 2, 3], "knex_migrations": [1]},
    "bigcapital_tenant_bbb": {"accounts": [1], "knex_migrations": [1]},
    "other_db": {"x": [1]},
}


def _proc(rc=0, stdout=b"", stderr=b""):
    return subprocess.CompletedProcess([], rc, stdout, stderr)


class FakeStorage:
    """Stand-in for backup.DockerVolume that records when it was exported."""

    def __init__(self, events, fail=False):
        self.events, self.fail = events, fail

    def export(self, volume, fileobj):
        self.events.append(("export", volume))
        if self.fail:
            raise backup.BackupError("tar failed")
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tf:
            data = b"meta"
            ti = tarfile.TarInfo("./meta/db.sqlite")
            ti.size = len(data)
            tf.addfile(ti, io.BytesIO(data))
        fileobj.write(buf.getvalue())


class ServicesStoppedTest(unittest.TestCase):
    def test_stops_in_order_and_restarts_in_reverse(self):
        with mock.patch.object(backup.subprocess, "run", return_value=_proc()) as run:
            with backup.services_stopped([("server", "s1"), ("garage", "g1")]):
                pass
        self.assertEqual([c.args[0] for c in run.call_args_list],
                         [["docker", "stop", "s1"], ["docker", "stop", "g1"],
                          ["docker", "start", "g1"], ["docker", "start", "s1"]])

    def test_restarts_even_when_the_block_fails(self):
        with mock.patch.object(backup.subprocess, "run", return_value=_proc()) as run:
            with self.assertRaises(RuntimeError):
                with backup.services_stopped([("server", "s1"), ("garage", "g1")]):
                    raise RuntimeError("copy failed")
        self.assertIn(["docker", "start", "g1"], [c.args[0] for c in run.call_args_list])
        self.assertIn(["docker", "start", "s1"], [c.args[0] for c in run.call_args_list])

    def test_restarts_what_was_stopped_when_a_stop_fails(self):
        def fake(args, **kw):
            return _proc(1, stderr=b"boom") if args[:2] == ["docker", "stop"] and args[2] == "g1" else _proc()

        with mock.patch.object(backup.subprocess, "run", side_effect=fake) as run:
            with self.assertRaises(backup.BackupError):
                with backup.services_stopped([("server", "s1"), ("garage", "g1")]):
                    self.fail("block must not run")
        calls = [c.args[0] for c in run.call_args_list]
        self.assertIn(["docker", "start", "s1"], calls)
        # g1 is recorded before its stop runs, so it is started again too (harmless if it never stopped)
        self.assertIn(["docker", "start", "g1"], calls)

    def test_ctrl_c_during_stop_still_restarts_that_service(self):
        def fake(args, **kw):
            if args == ["docker", "stop", "s1"]:
                raise KeyboardInterrupt  # the daemon may still finish this stop
            return _proc()

        with mock.patch.object(backup.subprocess, "run", side_effect=fake) as run:
            with self.assertRaises(KeyboardInterrupt):
                with backup.services_stopped([("server", "s1"), ("garage", "g1")]):
                    self.fail("block must not run")
        calls = [c.args[0] for c in run.call_args_list]
        self.assertIn(["docker", "start", "s1"], calls)
        self.assertNotIn(["docker", "stop", "g1"], calls)

    def test_second_ctrl_c_during_restart_finishes_restarts_then_reraises(self):
        state = {"interrupted": False}

        def fake(args, **kw):
            if args == ["docker", "start", "g1"] and not state["interrupted"]:
                state["interrupted"] = True
                raise KeyboardInterrupt
            return _proc()

        logs = []
        with mock.patch.object(backup.subprocess, "run", side_effect=fake) as run:
            with self.assertRaises(KeyboardInterrupt):
                with backup.services_stopped([("server", "s1"), ("garage", "g1")], log=logs.append):
                    raise KeyboardInterrupt  # the first Ctrl-C, during the copy
        calls = [c.args[0] for c in run.call_args_list]
        self.assertEqual(calls.count(["docker", "start", "g1"]), 2, "the interrupted start is retried")
        self.assertIn(["docker", "start", "s1"], calls)
        self.assertTrue(any("finishing the restarts" in m for m in logs), logs)

    def test_repeated_ctrl_c_on_one_restart_is_reported(self):
        def fake(args, **kw):
            if args == ["docker", "start", "g1"]:
                raise KeyboardInterrupt
            return _proc()

        with mock.patch.object(backup.subprocess, "run", side_effect=fake) as run:
            with self.assertRaises(backup.BackupError) as cm:
                with backup.services_stopped([("server", "s1"), ("garage", "g1")]):
                    pass
        self.assertIn("garage (g1): interrupted", str(cm.exception))
        self.assertIn(["docker", "start", "s1"], [c.args[0] for c in run.call_args_list])

    def test_reports_a_failed_restart(self):
        def fake(args, **kw):
            return _proc(1, stderr=b"nope") if args[1] == "start" else _proc()

        with mock.patch.object(backup.subprocess, "run", side_effect=fake):
            with self.assertRaises(backup.BackupError) as cm:
                with backup.services_stopped([("garage", "g1")]):
                    pass
        self.assertIn("garage", str(cm.exception))


class QuiesceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.events = []

    @contextlib.contextmanager
    def _quiesce(self):
        self.events.append("stop")
        try:
            yield
        finally:
            self.events.append("start")

    def test_volume_copy_runs_inside_quiesce(self):
        archive = backup.create_backup(FakeDb(SAMPLE), self.tmp, "bigcapital_system", "bigcapital_tenant_",
                                       FakeStorage(self.events), ["evenbooks_garage"], quiesce=self._quiesce)
        self.assertEqual(self.events, ["stop", ("export", "evenbooks_garage"), "start"])
        with tarfile.open(archive) as tf:
            manifest = json.load(tf.extractfile("manifest.json"))
        self.assertEqual(manifest["storage"][0]["files"].keys(), {"meta/db.sqlite"})

    def test_quiesce_released_when_copy_fails(self):
        with self.assertRaises(backup.BackupError):
            backup.create_backup(FakeDb(SAMPLE), self.tmp, "bigcapital_system", "bigcapital_tenant_",
                                 FakeStorage(self.events, fail=True), ["evenbooks_garage"], quiesce=self._quiesce)
        self.assertEqual(self.events, ["stop", ("export", "evenbooks_garage"), "start"])

    def test_no_quiesce_without_storage(self):
        backup.create_backup(FakeDb(SAMPLE), self.tmp, "bigcapital_system", "bigcapital_tenant_",
                             quiesce=self._quiesce)
        self.assertEqual(self.events, [])

    def test_rejects_bad_volume_name(self):
        with self.assertRaises(backup.BackupError):
            backup.create_backup(FakeDb(SAMPLE), self.tmp, "bigcapital_system", "bigcapital_tenant_",
                                 FakeStorage(self.events), ["../etc"])


class MainStopsServicesTest(unittest.TestCase):
    """backup.main() with every docker call mocked."""

    def _docker(self, calls):
        def fake(args, **kw):
            calls.append(args)
            if args[:2] == ["docker", "ps"]:
                service = [a for a in args if a.startswith("label=com.docker.compose.service=")][0].split("=")[-1]
                return _proc(stdout={"mysql": b"m1\n", "server": b"s1\n", "garage": b"g1\n"}[service])
            if args[:2] == ["docker", "inspect"]:
                info = {"Config": {"Image": "mariadb:10.2", "Env": [], "Labels": {}}, "Image": "sha",
                        "Mounts": [{"Type": "volume", "Name": "evenbooks_garage", "Destination": "/var/lib/garage"}]}
                return _proc(stdout=json.dumps([info]).encode())
            if args[1] in ("stop", "start"):
                return _proc()
            return _proc(1)  # docker exec cat package.json etc.
        return fake

    def _run_main(self, extra):
        calls, seen = [], {}
        tmp = tempfile.mkdtemp()

        def fake_create(*args, quiesce=None, **kw):
            seen["volumes"] = args[5]
            if quiesce:
                with quiesce():
                    calls.append("COPY")
            raise backup.BackupError("stop here")

        with mock.patch.object(backup.subprocess, "run", side_effect=self._docker(calls)), \
                mock.patch.object(backup, "create_backup", side_effect=fake_create), \
                contextlib.redirect_stderr(io.StringIO()):
            rc = backup.main(["--project", "evenbooks", "--output-dir", tmp] + extra)
        self.assertEqual(rc, 1)
        self.assertEqual(seen["volumes"], ["evenbooks_garage"])
        return [c[:3] if isinstance(c, list) else c for c in calls if c == "COPY" or c[1] in ("stop", "start")]

    def test_stops_server_and_garage_by_default(self):
        self.assertEqual(self._run_main([]), [["docker", "stop", "s1"], ["docker", "stop", "g1"], "COPY",
                                              ["docker", "start", "g1"], ["docker", "start", "s1"]])

    def test_no_stop_opt_out(self):
        self.assertEqual(self._run_main(["--no-stop"]), [])


class HardeningTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()

    def test_dollar_no_longer_a_valid_db_name(self):
        with self.assertRaises(backup.BackupError):
            backup.quote_ident("x$MYSQL_PWD")
        with self.assertRaises(backup.BackupError):
            restore.target_name("x$MYSQL_PWD", "")

    def test_shell_arguments_are_quoted(self):
        db = backup.DockerMysql("c1")
        with mock.patch.object(backup, "quote_ident", side_effect=lambda n: f"`{n}`"), \
                mock.patch.object(backup.subprocess, "Popen") as popen:
            popen.return_value.wait.return_value = 0
            db.load("a b;c", io.BytesIO(b""))
            with db.dump(["x y"]):
                pass
        load_script, dump_script = popen.call_args_list[0].args[0][-1], popen.call_args_list[1].args[0][-1]
        self.assertTrue(load_script.endswith(" 'a b;c'"), load_script)
        self.assertTrue(dump_script.endswith(" 'x y'"), dump_script)

    def test_volume_name_checked_before_docker_runs(self):
        vol = backup.DockerVolume("img")
        with mock.patch.object(backup.subprocess, "run") as run:
            with self.assertRaises(backup.BackupError):
                vol.export("/etc", io.BytesIO())
            with self.assertRaises(backup.BackupError):
                vol.restore("a:/x", io.BytesIO(), clear=True)
        run.assert_not_called()

    @unittest.skipUnless(os.name == "posix", "POSIX file modes")
    def test_archive_is_private(self):
        old = os.umask(0o022)
        try:
            archive = backup.create_backup(FakeDb(SAMPLE), self.tmp, "bigcapital_system", "bigcapital_tenant_")
        finally:
            os.umask(old)
        self.assertEqual(stat.S_IMODE(os.stat(archive).st_mode), 0o600)

    def test_same_second_backups_do_not_collide(self):
        now = dt.datetime(2026, 1, 1, 2, 0, 0, tzinfo=dt.timezone.utc)
        paths = [backup.create_backup(FakeDb(SAMPLE), self.tmp, "bigcapital_system", "bigcapital_tenant_", now=now)
                 for _ in range(3)]
        self.assertEqual([os.path.basename(p) for p in paths],
                         ["evenbooks-backup-20260101T020000Z.tar", "evenbooks-backup-20260101T020000Z-1.tar",
                          "evenbooks-backup-20260101T020000Z-2.tar"])


class SplitDumpTest(unittest.TestCase):
    def test_splits_per_database_and_drops_database_names(self):
        files = {}

        def opener(db):
            files[db] = io.BytesIO()
            files[db].close = lambda: None
            return files[db]

        names = backup.split_dump(io.BytesIO(render_dump({"a": {"t": [1]}, "b": {"u": [2, 3]}})), opener)
        self.assertEqual(names, ["a", "b"])
        a, b = files["a"].getvalue(), files["b"].getvalue()
        for body in (a, b):
            self.assertTrue(body.startswith(HEADER), "dump header repeated in each file")
            self.assertNotIn(b"CREATE DATABASE", body)
            self.assertNotIn(b"USE `", body)
            self.assertNotIn(b"ALTER DATABASE `", body)
            self.assertIn(b"ALTER DATABASE CHARACTER SET latin1", body)
        self.assertIn(b"INSERT INTO `t` VALUES (1)", a)
        self.assertNotIn(b"`u`", a)
        self.assertIn(b"INSERT INTO `u` VALUES (3)", b)
        self.assertTrue(b.endswith(FOOTER))

    def test_counts_rows_from_the_dump_itself(self):
        dump = HEADER + (
            b"--\n-- Current Database: `a`\n--\n\nUSE `a`;\n"
            b"CREATE TABLE `t` (`id` int, `memo` text);\n"
            b"INSERT INTO `t` VALUES (1,'x),(y'),(2,'it\\'s (3)'),(3,NULL);\n"
            b"INSERT INTO `t` VALUES (4,0x2829);\n"
            b"CREATE TABLE `empty` (`id` int);\n"
            b"/*!50001 CREATE TABLE `v` (\n  `id` tinyint NOT NULL\n) ENGINE=MyISAM */;\n"
            b"--\n-- Current Database: `b`\n--\n\n"
        ) + FOOTER
        counts = {}
        names = backup.split_dump(io.BytesIO(dump), lambda db: io.BytesIO(), counts)
        self.assertEqual(names, ["a", "b"])
        self.assertEqual(counts, {"a": {"t": 4, "empty": 0}, "b": {}})

    def test_rejects_dump_without_database_markers(self):
        with self.assertRaises(backup.BackupError):
            backup.split_dump(io.BytesIO(HEADER + FOOTER), lambda db: io.BytesIO())


class NamingTest(unittest.TestCase):
    def test_target_name(self):
        self.assertEqual(restore.target_name("bigcapital_system", ""), "bigcapital_system")
        self.assertEqual(restore.target_name("bigcapital_tenant_x", "scratch_"), "scratch_bigcapital_tenant_x")

    def test_rejects_unsafe_prefix(self):
        with self.assertRaises(backup.BackupError):
            restore.target_name("bigcapital_system", "bad`; drop")
        with self.assertRaises(backup.BackupError):
            restore.target_name("a" * 60, "longprefix_")  # over MariaDB's 64-char limit


class RoundTripTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.src = FakeDb(SAMPLE)
        self.archive = backup.create_backup(self.src, self.tmp, system_db="bigcapital_system",
                                            tenant_prefix="bigcapital_tenant_", storage=None,
                                            source={"compose_project": "test"})

    def test_archive_layout_and_manifest(self):
        self.assertRegex(os.path.basename(self.archive), r"^evenbooks-backup-\d{8}T\d{6}Z\.tar$")
        with tarfile.open(self.archive) as tf:
            names = tf.getnames()
            manifest = json.load(tf.extractfile("manifest.json"))
        self.assertIn("databases/bigcapital_system.sql.gz", names)
        self.assertEqual([d["name"] for d in manifest["databases"]],
                         ["bigcapital_system", "bigcapital_tenant_aaa", "bigcapital_tenant_bbb"])
        self.assertEqual(manifest["databases"][0]["role"], "system")
        self.assertEqual(manifest["databases"][1]["role"], "tenant")
        self.assertEqual(manifest["databases"][1]["row_counts"], {"accounts": 3, "knex_migrations": 1})
        self.assertEqual(manifest["databases"][1]["latest_migration"], "20260101000000_x.js")
        self.assertEqual(manifest["mariadb_version"], "10.2.44-MariaDB")
        self.assertEqual(len(manifest["databases"][0]["sha256"]), 64)
        self.assertNotIn("other_db", json.dumps(manifest))

    def test_manifest_counts_come_from_the_dumped_snapshot(self):
        class Busy(FakeDb):
            def table_counts(self, dbs):  # live counts that moved on after the dump
                return {d: {t: 999 for t in self.data[d]} for d in dbs}

        archive = backup.create_backup(Busy(SAMPLE), os.path.join(self.tmp, "busy"), system_db="bigcapital_system",
                                       tenant_prefix="bigcapital_tenant_")
        with tarfile.open(archive) as tf:
            manifest = json.load(tf.extractfile("manifest.json"))
        self.assertEqual(manifest["databases"][1]["row_counts"], {"accounts": 3, "knex_migrations": 1})

    def test_restore_with_prefix_into_same_server(self):
        dst = self.src
        report = restore.restore(self.archive, dst, target_prefix="scratch_", skip_storage=True)
        self.assertTrue(report["ok"], report)
        self.assertEqual(dst.data["scratch_bigcapital_tenant_aaa"], SAMPLE["bigcapital_tenant_aaa"])
        self.assertEqual(dst.data["scratch_bigcapital_system"], SAMPLE["bigcapital_system"])
        self.assertEqual(dst.meta["scratch_bigcapital_system"], ("latin1", "latin1_swedish_ci"))
        self.assertEqual(dst.data["bigcapital_system"], SAMPLE["bigcapital_system"], "source untouched")
        self.assertEqual(dst.dropped, [])

    def test_refuses_non_empty_targets_without_force(self):
        dst = FakeDb({"bigcapital_tenant_bbb": {"accounts": [9]}})
        with self.assertRaises(backup.BackupError) as cm:
            restore.restore(self.archive, dst, skip_storage=True)
        self.assertIn("bigcapital_tenant_bbb", str(cm.exception))
        self.assertNotIn("bigcapital_system", dst.data, "nothing restored when the guard trips")

    def test_force_replaces_non_empty_targets(self):
        dst = FakeDb({"bigcapital_tenant_bbb": {"accounts": [9]}})
        report = restore.restore(self.archive, dst, force=True, skip_storage=True)
        self.assertTrue(report["ok"])
        self.assertEqual(dst.dropped, ["bigcapital_tenant_bbb"])
        self.assertEqual(dst.data["bigcapital_tenant_bbb"]["accounts"], [1])

    def test_empty_existing_database_is_reused(self):
        dst = FakeDb({"bigcapital_system": {}})
        report = restore.restore(self.archive, dst, skip_storage=True)
        self.assertTrue(report["ok"])
        self.assertEqual(dst.data["bigcapital_system"]["users"], [1, 2])

    def test_dry_run_changes_nothing(self):
        dst = FakeDb()
        report = restore.restore(self.archive, dst, dry_run=True, skip_storage=True)
        self.assertEqual(dst.data, {})
        self.assertEqual(len(report["plan"]), 3)

    def test_prefix_requires_explicit_storage_choice(self):
        manifest_with_storage = self._rewrite_manifest(lambda m: m.update(storage=[{"volume": "v", "file": "x"}]))
        with self.assertRaises(backup.BackupError):
            restore.restore(manifest_with_storage, FakeDb(), target_prefix="scratch_")

    def test_detects_tampered_member(self):
        tampered = os.path.join(self.tmp, "tampered.tar")
        with tarfile.open(self.archive) as src, tarfile.open(tampered, "w") as dst:
            for m in src.getmembers():
                data = src.extractfile(m).read()
                if m.name == "databases/bigcapital_tenant_aaa.sql.gz":
                    data = data[:-1] + bytes([data[-1] ^ 1])
                m.size = len(data)
                dst.addfile(m, io.BytesIO(data))
        with self.assertRaises(backup.BackupError) as cm:
            restore.restore(tampered, FakeDb(), skip_storage=True)
        self.assertIn("checksum", str(cm.exception))

    def test_rejects_unsafe_member_names(self):
        bad = self._rewrite_manifest(lambda m: m["databases"][0].update(file="../evil.sql.gz"))
        with self.assertRaises(backup.BackupError):
            restore.restore(bad, FakeDb(), skip_storage=True)

    def test_verify_reports_row_count_mismatch(self):
        class Lossy(FakeDb):
            def load(self, name, stream):
                super().load(name, stream)
                if name.endswith("tenant_aaa"):
                    self.data[name]["accounts"].pop()

        report = restore.restore(self.archive, Lossy(), skip_storage=True)
        self.assertFalse(report["ok"])
        self.assertEqual(report["mismatches"],
                         [{"database": "bigcapital_tenant_aaa", "table": "accounts", "expected": 3, "actual": 2}])

    def test_rejects_invalid_manifest_volume(self):
        bad = self._rewrite_manifest(lambda m: m.update(storage=[{"volume": "/etc", "file": "storage/x.tar.gz",
                                                                   "sha256": "", "bytes": 0}]))
        with self.assertRaises(backup.BackupError) as cm:
            restore.restore(bad, FakeDb(), storage=object())
        self.assertIn("volume", str(cm.exception))

    def test_rejects_invalid_storage_volume_argument(self):
        with self.assertRaises(backup.BackupError):
            restore.restore(self.archive, FakeDb(), storage_volume="x:/data", skip_storage=True)

    def test_refuses_live_restore_while_services_run(self):
        dst = FakeDb()
        with self.assertRaises(backup.BackupError) as cm:
            restore.restore(self.archive, dst, skip_storage=True, running_services=["server", "garage"])
        self.assertIn("server, garage", str(cm.exception))
        self.assertEqual(dst.data, {}, "nothing changed")

    def test_dry_run_reports_the_running_refusal(self):
        with self.assertRaises(backup.BackupError) as cm:
            restore.restore(self.archive, FakeDb(), force=True, dry_run=True, skip_storage=True,
                            running_services=["server", "garage"])
        self.assertIn("--allow-running", str(cm.exception))

    def test_force_alone_does_not_override_running_check(self):
        dst = FakeDb()
        with self.assertRaises(backup.BackupError) as cm:
            restore.restore(self.archive, dst, force=True, skip_storage=True, running_services=["server"])
        self.assertIn("--allow-running", str(cm.exception))
        self.assertEqual(dst.data, {}, "nothing changed")

    def test_cli_force_alone_refuses_while_running(self):
        with mock.patch.object(restore, "find_container", return_value="m1"), \
                mock.patch.object(restore, "inspect", return_value={"Config": {"Image": "mariadb"}}), \
                mock.patch.object(restore, "running_services", return_value=["server"]), \
                mock.patch.object(restore, "restore", wraps=restore.restore) as wrapped, \
                mock.patch("sys.stderr", new_callable=io.StringIO) as err:
            self.assertEqual(restore.main([self.archive, "--force", "--skip-storage"]), 1)
        self.assertFalse(wrapped.call_args.kwargs["allow_running"])
        self.assertIn("--allow-running", err.getvalue())

    def test_allow_running_overrides_running_check_with_warning(self):
        logs = []
        report = restore.restore(self.archive, FakeDb(), skip_storage=True, allow_running=True,
                                 running_services=["garage"], log=logs.append)
        self.assertTrue(report["ok"])
        self.assertTrue(any(m.startswith("WARNING") and "garage" in m for m in logs), logs)

    def test_running_check_skipped_for_prefixed_test_restore(self):
        report = restore.restore(self.archive, FakeDb(), target_prefix="scratch_", skip_storage=True,
                                 running_services=["server", "garage"])
        self.assertTrue(report["ok"])

    def test_running_services_lookup(self):
        def fake(args, **kw):
            return _proc(stdout=b"g1\n" if "label=com.docker.compose.service=garage" in args else b"")

        with mock.patch.object(backup.subprocess, "run", side_effect=fake):
            self.assertEqual(restore.running_services("evenbooks"), ["garage"])

    def test_partial_failure_explains_recovery(self):
        class Flaky(FakeDb):
            def load(self, name, stream):
                if name.endswith("tenant_aaa"):
                    raise backup.BackupError("loading failed")
                super().load(name, stream)

        with self.assertRaises(backup.BackupError) as cm:
            restore.restore(self.archive, Flaky(), skip_storage=True)
        self.assertIn("re-run the same command with --force", str(cm.exception))

    def _interrupted_restore(self, exc):
        class Broken(FakeDb):
            def load(self, name, stream):
                if name.endswith("tenant_aaa"):
                    raise exc
                super().load(name, stream)

        logs = []
        with self.assertRaises(type(exc)) as cm:
            restore.restore(self.archive, Broken(), skip_storage=True, log=logs.append)
        self.assertIs(cm.exception, exc, "the original exception is re-raised unchanged")
        self.assertTrue(any("re-run the same command with --force" in m for m in logs), logs)

    def test_ctrl_c_mid_restore_explains_recovery(self):
        self._interrupted_restore(KeyboardInterrupt())

    def test_os_error_mid_restore_explains_recovery(self):
        self._interrupted_restore(OSError(28, "No space left on device"))

    def test_corrupt_gzip_mid_restore_explains_recovery(self):
        self._interrupted_restore(gzip.BadGzipFile("Not a gzipped file"))

    def test_no_recovery_hint_when_refused_before_changes(self):
        logs = []
        with self.assertRaises(backup.BackupError):
            restore.restore(self.archive, FakeDb(), skip_storage=True, running_services=["server"],
                            log=logs.append)
        self.assertFalse(any("re-run" in m for m in logs), logs)

    def _rewrite_manifest(self, change):
        path = os.path.join(self.tmp, "rewritten.tar")
        with tarfile.open(self.archive) as src, tarfile.open(path, "w") as dst:
            for m in src.getmembers():
                data = src.extractfile(m).read()
                if m.name == "manifest.json":
                    manifest = json.loads(data)
                    change(manifest)
                    data = json.dumps(manifest).encode()
                m.size = len(data)
                dst.addfile(m, io.BytesIO(data))
        return path


if __name__ == "__main__":
    unittest.main()
