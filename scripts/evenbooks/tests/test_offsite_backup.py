import datetime as dt
import os
import sys
import tempfile
import textwrap
import threading
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import offsite_backup as ob  # noqa: E402


def name(d, kind="backup"):
    ext = "tar" if kind == "backup" else "env"
    return f"evenbooks-{kind}-{d.strftime('%Y%m%dT%H%M%SZ')}.{ext}.age"


class SelectDeleteTest(unittest.TestCase):
    now = dt.datetime(2026, 12, 18, 3, 0, 0)

    def days(self, n):
        return [self.now - dt.timedelta(days=i, hours=0) for i in range(n)]

    def test_keeps_recent_and_monthly(self):
        names = [name(d) for d in self.days(400)]
        doomed = set(ob.select_delete(names, self.now, 14, 6))
        kept = set(names) - doomed
        self.assertTrue(all(name(d) in kept for d in self.days(14)))
        self.assertIn(name(dt.datetime(2026, 10, 1, 3)), kept)       # a recent first-of-month
        self.assertNotIn(name(dt.datetime(2025, 10, 1, 3)), kept)    # older than 6 months
        self.assertIn(name(dt.datetime(2026, 11, 20, 3)), doomed)    # mid-month, older than 14 days
        self.assertLess(len(kept), 30)

    def test_never_returns_foreign_names_or_deletes_newest(self):
        names = [name(self.now - dt.timedelta(days=100)), "notes.txt", "evenbooks-backup-bad.tar.age"]
        doomed = ob.select_delete(names, self.now)
        self.assertNotIn("notes.txt", doomed)
        self.assertNotIn("evenbooks-backup-bad.tar.age", doomed)
        self.assertEqual(doomed, [])  # the only real object is the newest: kept

    def test_env_and_archive_pruned_independently(self):
        old = self.now - dt.timedelta(days=60)
        names = [name(old, "backup"), name(old, "env")] + [name(d) for d in self.days(5)] \
            + [name(d, "env") for d in self.days(5)]
        doomed = ob.select_delete(names, self.now, 14, 0)
        self.assertEqual(sorted(doomed), sorted([name(old, "backup"), name(old, "env")]))

    def test_always_keep_newest_applies_per_kind(self):
        # five old archives, one old env copy: the newest-3 rule must not let the archives crowd out the env copy's
        # own protection, nor the reverse
        base = self.now - dt.timedelta(days=200)
        archives = [name(base + dt.timedelta(days=i), "backup") for i in range(5)]
        envs = [name(base + dt.timedelta(days=i, hours=1), "env") for i in range(5)]
        doomed = set(ob.select_delete(archives + envs, self.now, 14, 0))
        for kind_names in (archives, envs):
            newest = sorted(kind_names)[-3:]
            self.assertFalse(doomed & set(newest))
            self.assertEqual(len(doomed & set(kind_names)), 2)

    def test_config_environment_wins(self):
        os.environ["BACKUP_TEST_KEY"] = "env"
        self.assertEqual(ob.load_config("/nonexistent")["BACKUP_TEST_KEY"], "env")


class UploadFailureTest(unittest.TestCase):
    def run_with(self, rclone_src):
        d = tempfile.mkdtemp()
        age = os.path.join(d, "fakeage.py")
        rcl = os.path.join(d, "fakerclone.py")
        with open(age, "w") as f:
            f.write("import sys\nwhile True:\n    b = sys.stdin.buffer.read(65536)\n    if not b: break\n"
                    "    sys.stdout.buffer.write(b); sys.stdout.buffer.flush()\n")
        with open(rcl, "w") as f:
            f.write(textwrap.dedent(rclone_src))
        src = os.path.join(d, "src.bin")
        with open(src, "wb") as f:
            f.write(os.urandom(20 * 1024 * 1024))
        cfg = {"AGE_CMD": f'"{sys.executable}" "{age}"', "RCLONE_CMD": f'"{sys.executable}" "{rcl}"',
               "BACKUP_REMOTE": "x:y", "BACKUP_AGE_RECIPIENT": "age1abc"}
        result = {}

        def go():
            try:
                ob.upload_encrypted(cfg, src, "n.tar.age")
            except ob.OffsiteError as e:
                result["err"] = str(e)
        t = threading.Thread(target=go, daemon=True)
        t.start()
        t.join(30)
        self.assertFalse(t.is_alive(), "upload_encrypted hung")
        return result

    def test_rclone_exits_early_fails_promptly(self):
        r = self.run_with("import sys\nsys.stderr.write('boom')\nsys.exit(1)\n")
        self.assertIn("rclone rcat failed", r.get("err", ""))


if __name__ == "__main__":
    unittest.main()
