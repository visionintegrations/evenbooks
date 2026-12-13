"""Unit tests for scripts/evenbooks/backup.py and restore.py (no Docker needed).

Run: python -m unittest discover -s scripts/evenbooks/tests
"""
import contextlib
import io
import json
import os
import re
import sys
import tarfile
import tempfile
import unittest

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
