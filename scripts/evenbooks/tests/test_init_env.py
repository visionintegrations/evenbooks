import os
import stat
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import init_env  # noqa: E402

EXAMPLE = open(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".env.example"), encoding="utf-8").read()


class InitEnvTest(unittest.TestCase):
    site = {"BASE_URL": "https://books.example.org", "MAIL_HOST": "smtp.example.org", "MAIL_PORT": "587"}

    def test_generates_secrets_and_applies_site(self):
        env = init_env.parse_kv(init_env.build(EXAMPLE, {}, self.site, "open"))
        for k in init_env.GENERATED:
            self.assertGreaterEqual(len(env[k]), 24, k)
        self.assertEqual(env["BASE_URL"], "https://books.example.org")
        self.assertEqual(env["SIGNUP_DISABLED"], "false")
        self.assertEqual(env["TRUST_PROXY"], "2")
        self.assertEqual(env["TWO_FACTOR_ISSUER"], "Evenbooks")
        self.assertEqual(env["POSTHOG_API_KEY"], "")
        self.assertEqual(env["CLICKHOUSE_ENABLED"], "false")

    def test_rerun_keeps_secrets_and_flips_signup_only(self):
        first = init_env.parse_kv(init_env.build(EXAMPLE, {}, self.site, "open"))
        second = init_env.parse_kv(init_env.build(EXAMPLE, first, self.site, "closed"))
        for k in init_env.GENERATED:
            self.assertEqual(first[k], second[k], k)
        self.assertEqual(second["SIGNUP_DISABLED"], "true")
        third = init_env.parse_kv(init_env.build(EXAMPLE, second, self.site))
        self.assertEqual(third["SIGNUP_DISABLED"], "true")  # no --signup: unchanged

    def test_no_duplicate_keys_and_newline_rejected(self):
        text = init_env.build(EXAMPLE, {}, self.site)
        keys = [l.split("=")[0] for l in text.splitlines() if l[:1].isupper() and "=" in l]
        self.assertEqual(len(keys), len(set(keys)))
        with self.assertRaises(ValueError):
            init_env.build(EXAMPLE, {}, {"BASE_URL": "https://a\nB=c"})

    @unittest.skipIf(os.name == "nt", "POSIX modes")
    def test_file_mode(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, ".env")
            init_env.write_private(p, "A=1\n")
            self.assertEqual(stat.S_IMODE(os.stat(p).st_mode), 0o600)

    def test_custom_keys_in_existing_env_survive(self):
        out = init_env.parse_kv(init_env.build(EXAMPLE, {"MY_CUSTOM_FLAG": "keep me"}, self.site))
        self.assertEqual(out["MY_CUSTOM_FLAG"], "keep me")

    def test_failed_write_keeps_old_file_and_leaves_no_temp(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, ".env")
            init_env.write_private(p, "OLD=1\n")
            real = os.replace

            def boom(*a, **k):
                raise OSError("disk full")
            os.replace = boom
            try:
                with self.assertRaises(OSError):
                    init_env.write_private(p, "NEW=2\n")
            finally:
                os.replace = real
            self.assertEqual(open(p).read(), "OLD=1\n")
            self.assertEqual(os.listdir(d), [".env"])


if __name__ == "__main__":
    unittest.main()
