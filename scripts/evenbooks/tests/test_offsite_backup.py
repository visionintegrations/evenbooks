import datetime as dt
import os
import sys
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
        names = [name(old, "backup"), name(old, "env")] + [name(d) for d in self.days(5)]
        doomed = ob.select_delete(names, self.now, 14, 0)
        self.assertEqual(sorted(doomed), sorted([name(old, "backup"), name(old, "env")]))

    def test_config_environment_wins(self):
        os.environ["BACKUP_TEST_KEY"] = "env"
        self.assertEqual(ob.load_config("/nonexistent")["BACKUP_TEST_KEY"], "env")


if __name__ == "__main__":
    unittest.main()
