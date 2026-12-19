import json
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import backup  # noqa: E402
import backup_status as bs  # noqa: E402
import offsite_backup as ob  # noqa: E402


def read(d):
    with open(os.path.join(d, bs.FILE_NAME)) as f:
        return json.load(f)


class WriteStatusTest(unittest.TestCase):
    def test_format_and_no_extra_keys(self):
        d = tempfile.mkdtemp()
        self.assertTrue(bs.write_status(True, 1048576, d))
        doc = read(d)
        self.assertEqual(set(doc), {"format", "format_version", "result", "finished_at", "size_bytes"})
        self.assertEqual((doc["format"], doc["format_version"], doc["result"], doc["size_bytes"]),
                         ("evenbooks-backup-status", 1, "success", 1048576))
        self.assertRegex(doc["finished_at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")

    def test_failed_has_null_size(self):
        d = tempfile.mkdtemp()
        bs.write_status(False, None, d)
        self.assertEqual((read(d)["result"], read(d)["size_bytes"]), ("failed", None))

    def test_atomic_replace_leaves_no_temp_and_uses_os_replace(self):
        d = tempfile.mkdtemp()
        bs.write_status(True, 1, d)
        with mock.patch("backup_status.os.replace", wraps=os.replace) as rep:
            bs.write_status(False, None, d)
        self.assertEqual(rep.call_count, 1)
        src, dst = rep.call_args[0]
        self.assertEqual(os.path.dirname(src), d)
        self.assertEqual(dst, os.path.join(d, bs.FILE_NAME))
        self.assertEqual(os.listdir(d), [bs.FILE_NAME])
        self.assertEqual(read(d)["result"], "failed")

    def test_failed_replace_keeps_old_file_and_cleans_up(self):
        d = tempfile.mkdtemp()
        bs.write_status(True, 1, d)
        with mock.patch("backup_status.os.replace", side_effect=OSError("x")):
            self.assertFalse(bs.write_status(False, None, d))
        self.assertEqual(read(d)["result"], "success")
        self.assertEqual(os.listdir(d), [bs.FILE_NAME])

    def test_unwritable_directory_warns_without_raising(self):
        d = tempfile.mkdtemp()
        blocker = os.path.join(d, "file")
        open(blocker, "w").close()
        self.assertFalse(bs.write_status(True, 1, os.path.join(blocker, "sub")))

    def test_env_directory(self):
        d = tempfile.mkdtemp()
        with mock.patch.dict(os.environ, {"BACKUP_STATUS_DIR": d}):
            bs.write_status(True, 5)
        self.assertEqual(read(d)["size_bytes"], 5)


class BackupPyTest(unittest.TestCase):
    def run_main(self, ok, extra=()):
        d = tempfile.mkdtemp()
        arch = os.path.join(d, "a.tar")
        with open(arch, "wb") as f:
            f.write(b"x" * 100)

        def fake(a):
            if ok:
                backup._LAST["size"] = 100
            return 0 if ok else 1
        with mock.patch.object(backup, "_main", side_effect=fake):
            code = backup.main(["--status-dir", d, *extra])
        return code, d

    def test_success(self):
        code, d = self.run_main(True)
        self.assertEqual(code, 0)
        self.assertEqual((read(d)["result"], read(d)["size_bytes"]), ("success", 100))

    def test_failure_keeps_exit_code(self):
        code, d = self.run_main(False)
        self.assertEqual(code, 1)
        self.assertEqual((read(d)["result"], read(d)["size_bytes"]), ("failed", None))

    def test_no_status_flag(self):
        code, d = self.run_main(True, ["--no-status"])
        self.assertFalse(os.path.exists(os.path.join(d, bs.FILE_NAME)))

    def test_unwritable_status_does_not_change_exit_code(self):
        d = tempfile.mkdtemp()
        blocker = os.path.join(d, "f")
        open(blocker, "w").close()
        for ok in (True, False):
            with mock.patch.object(backup, "_main", return_value=0 if ok else 1):
                self.assertEqual(backup.main(["--status-dir", os.path.join(blocker, "x")]), 0 if ok else 1)


class OffsiteTest(unittest.TestCase):
    def run_main(self, run_effect, status_dir):
        cfg = {"BACKUP_REMOTE": "x:y", "BACKUP_STATUS_DIR": status_dir}
        with mock.patch.object(ob, "load_config", return_value=cfg), \
                mock.patch.object(ob, "ping"), \
                mock.patch.object(ob, "run_backup", side_effect=run_effect):
            return ob.main(["run"])

    def test_success_writes_success_with_size(self):
        d = tempfile.mkdtemp()

        def ok(cfg, info=None):
            info["size"] = 4096
        self.assertEqual(self.run_main(ok, d), 0)
        self.assertEqual((read(d)["result"], read(d)["size_bytes"]), ("success", 4096))

    def test_upload_failure_after_good_local_backup_is_failed(self):
        d = tempfile.mkdtemp()

        def bad(cfg, info=None):
            info["size"] = 4096
            raise ob.OffsiteError("rclone rcat failed: secret detail")
        self.assertEqual(self.run_main(bad, d), 1)
        doc = read(d)
        self.assertEqual(doc["result"], "failed")
        self.assertNotIn("secret", json.dumps(doc))

    def test_backup_failure_is_failed_null_size(self):
        d = tempfile.mkdtemp()
        self.assertEqual(self.run_main(ob.OffsiteError("backup.py failed"), d), 1)
        self.assertEqual((read(d)["result"], read(d)["size_bytes"]), ("failed", None))

    def test_unwritable_status_dir_keeps_exit_codes(self):
        d = tempfile.mkdtemp()
        blocker = os.path.join(d, "f")
        open(blocker, "w").close()
        bad = os.path.join(blocker, "x")
        self.assertEqual(self.run_main(lambda cfg, info=None: None, bad), 0)
        self.assertEqual(self.run_main(ob.OffsiteError("x"), bad), 1)

    def test_run_backup_passes_no_status_to_backup_py(self):
        with open(ob.__file__) as f:
            self.assertIn('"--no-status"', f.read())


class CrashLeavesFailedTest(unittest.TestCase):
    def stale(self):
        d = tempfile.mkdtemp()
        bs.write_status(True, 7, d)
        return d

    def offsite(self, d, run_effect=None, load_effect=None, command="run"):
        cfg = {"BACKUP_REMOTE": "x:y", "BACKUP_STATUS_DIR": d}
        with mock.patch.object(ob, "load_config", return_value=cfg, side_effect=load_effect), \
                mock.patch.object(ob, "ping"), \
                mock.patch.object(ob, "restore_test"), \
                mock.patch.object(ob, "run_backup", side_effect=run_effect):
            return ob.main([command, "--identity", "k"])

    def test_keyboard_interrupt_offsite(self):
        d = self.stale()
        with self.assertRaises(KeyboardInterrupt):
            self.offsite(d, KeyboardInterrupt())
        self.assertEqual((read(d)["result"], read(d)["size_bytes"]), ("failed", None))

    def test_unexpected_exception_during_upload(self):
        d = self.stale()
        with self.assertRaises(KeyError):
            self.offsite(d, KeyError("x"))
        self.assertEqual(read(d)["result"], "failed")

    def test_config_error_before_try(self):
        d = self.stale()
        with mock.patch.dict(os.environ, {"BACKUP_STATUS_DIR": d}):
            with self.assertRaises(ValueError):
                self.offsite(d, load_effect=ValueError("bad config"))
        self.assertEqual(read(d)["result"], "failed")

    def test_stale_success_replaced_at_start(self):
        d = self.stale()
        seen = {}

        def run(cfg, info=None):
            seen["during"] = read(d)["result"]
        self.assertEqual(self.offsite(d, run), 0)
        self.assertEqual(seen["during"], "failed")
        self.assertEqual(read(d)["result"], "success")

    def test_backup_py_crash_leaves_failed(self):
        d = self.stale()
        with mock.patch.object(backup, "_main", side_effect=KeyboardInterrupt()):
            with self.assertRaises(KeyboardInterrupt):
                backup.main(["--status-dir", d])
        self.assertEqual(read(d)["result"], "failed")

    def test_backup_py_stale_replaced_at_start(self):
        d = self.stale()
        seen = {}

        def main(a):
            seen["during"] = read(d)["result"]
            return 0
        with mock.patch.object(backup, "_main", side_effect=main):
            backup.main(["--status-dir", d])
        self.assertEqual(seen["during"], "failed")
        self.assertEqual(read(d)["result"], "success")

    def test_non_run_commands_and_no_status_do_not_touch_file(self):
        d = self.stale()
        self.offsite(d, command="restore-test")
        self.assertEqual(read(d)["result"], "success")
        with mock.patch.object(backup, "_main", side_effect=KeyboardInterrupt()):
            with self.assertRaises(KeyboardInterrupt):
                backup.main(["--status-dir", d, "--no-status"])
        self.assertEqual(read(d)["result"], "success")


@unittest.skipIf(os.name == "nt", "POSIX modes")
class DirectoryModeTest(unittest.TestCase):
    def test_created_directory_is_0755_under_umask_077(self):
        base = tempfile.mkdtemp()
        old = os.umask(0o077)
        try:
            bs.write_status(True, 1, os.path.join(base, "st"))
        finally:
            os.umask(old)
        self.assertEqual(os.stat(os.path.join(base, "st")).st_mode & 0o777, 0o755)

    def test_existing_directory_mode_kept_with_warning(self):
        d = tempfile.mkdtemp()
        os.chmod(d, 0o700)
        with mock.patch("sys.stderr") as err:
            bs.write_status(True, 1, d)
        self.assertEqual(os.stat(d).st_mode & 0o777, 0o700)
        self.assertTrue(err.write.called)


if __name__ == "__main__":
    unittest.main()
