"""Evenbooks offsite backup: encrypt before it leaves the host, upload, prune, report.

Usage:
  python3 scripts/evenbooks/offsite_backup.py run          [--config /etc/evenbooks/backup.env]
  python3 scripts/evenbooks/offsite_backup.py prune        [--config ...]
  python3 scripts/evenbooks/offsite_backup.py restore-test --identity KEYFILE [--object NAME] [--config ...]

`run` takes one archive with backup.py (databases and the uploaded-files volume), encrypts it with `age` to the
PUBLIC key in BACKUP_AGE_RECIPIENT, streams the ciphertext to the remote with `rclone rcat`, checks the remote size,
does the same for the deployment's .env (it holds the secrets a restore needs), prunes old objects and pings
BACKUP_PING_URL (healthchecks-style: URL on success, URL/fail on failure; a missing ping is also an alert). The host
only ever holds the public key, so a stolen host or bucket cannot read the backups. The private key stays with the
owner, off the host.

`restore-test` downloads the newest (or the named) archive, decrypts it with --identity, restores it next to the
live data as restoretest_* databases and a restoretest_garage volume (restore.py --target-prefix), checks the row
counts and file checksums, then removes what it created. The live data is not touched.

Settings (environment, or KEY=VALUE lines in --config; the environment wins):
  BACKUP_AGE_RECIPIENT   age public key (age1...), required for run
  BACKUP_REMOTE          rclone destination, e.g. offsite:my-bucket/evenbooks (rclone reads RCLONE_CONFIG_OFFSITE_*)
  BACKUP_PROJECT         compose project name (default evenbooks)
  BACKUP_ENV_FILE        deployment .env to include (default ./.env)
  BACKUP_LOCAL_DIR       where the plaintext archive is staged (default /var/backups/evenbooks); deleted after upload
  BACKUP_KEEP_DAYS       keep every object newer than this (default 14)
  BACKUP_KEEP_MONTHS     also keep the first backup of each month for this many months (default 6)
  BACKUP_PING_URL        optional monitor URL
  BACKUP_STATUS_DIR      where `run` writes backup-status.json (default /var/lib/evenbooks/backup-status)
  AGE_CMD, RCLONE_CMD    commands to run (default `age`, `rclone`)
Stdlib only.
"""
import argparse
import datetime as dt
import os
import re
import shlex
import shutil
import subprocess
import sys
import threading
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import backup_status  # noqa: E402
NAME_RE = re.compile(r"^evenbooks-(backup|env)-(\d{8}T\d{6}Z)(?:-\d+)?\.(tar|env)\.age$")
CHUNK = 1024 * 1024


class OffsiteError(Exception):
    pass


def load_config(path):
    cfg = {}
    if path and os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                cfg[k.strip()] = v.strip().strip("'\"")
    for k, v in os.environ.items():
        cfg[k] = v  # environment wins; also lets rclone's RCLONE_CONFIG_* pass through
    return cfg


def apply_rclone_env(cfg):
    """RCLONE_* settings from the config file must reach the rclone child process."""
    env = dict(os.environ)
    for k, v in cfg.items():
        if k.startswith("RCLONE_"):
            env[k] = v
    return env


def parse_stamp(name):
    m = NAME_RE.match(name)
    return dt.datetime.strptime(m.group(2), "%Y%m%dT%H%M%SZ") if m else None


def select_delete(names, now, keep_days=14, keep_months=6, keep_newest=3):
    """Names to delete. Keeps: the newest few, everything younger than keep_days, and the first object of each
    month for keep_months months. Names that are not ours are never returned."""
    stamped = sorted(((parse_stamp(n), n) for n in names if parse_stamp(n)), reverse=True)
    keep = set()
    for kind in ("backup", "env"):  # the newest few of each kind, so one kind cannot crowd the other out
        of_kind = [n for _, n in stamped if NAME_RE.match(n).group(1) == kind]
        keep.update(of_kind[:keep_newest])
    day_cut = now - dt.timedelta(days=keep_days)
    month_cut = now - dt.timedelta(days=30 * keep_months)
    first_of_month = {}
    for stamp, n in sorted(stamped):  # oldest first
        kind = NAME_RE.match(n).group(1)
        first_of_month.setdefault((kind, stamp.year, stamp.month), n)
    for stamp, n in stamped:
        if stamp >= day_cut:
            keep.add(n)
    for (kind, y, m), n in first_of_month.items():
        if parse_stamp(n) >= month_cut:
            keep.add(n)
    return sorted(n for _, n in stamped if n not in keep)


def _cmd(cfg, key, default):
    return shlex.split(cfg.get(key) or default)


def _run(args, env=None, **kw):
    return subprocess.run(args, env=env, capture_output=True, **kw)


def upload_encrypted(cfg, source_path, remote_name):
    """age-encrypt source_path and stream it to the remote under remote_name; returns the byte count."""
    age, rclone = _cmd(cfg, "AGE_CMD", "age"), _cmd(cfg, "RCLONE_CMD", "rclone")
    dest = cfg["BACKUP_REMOTE"].rstrip("/") + "/" + remote_name
    env = apply_rclone_env(cfg)
    with open(source_path, "rb") as src:
        enc = subprocess.Popen(age + ["-r", cfg["BACKUP_AGE_RECIPIENT"]], stdin=src, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE)
        up = subprocess.Popen(rclone + ["rcat", dest], stdin=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
        errs = {}

        def drain(key, proc):  # read stderr concurrently so neither child can block on a full pipe
            errs[key] = proc.stderr.read()
        readers = [threading.Thread(target=drain, args=(k, p), daemon=True) for k, p in (("age", enc), ("up", up))]
        for t in readers:
            t.start()
        total = 0
        try:
            while True:
                chunk = enc.stdout.read(CHUNK)
                if not chunk:
                    break
                total += len(chunk)
                up.stdin.write(chunk)
        except OSError:  # includes BrokenPipeError: rclone stopped reading
            pass
        finally:
            try:
                up.stdin.close()
            except OSError:
                pass
        up_rc = up.wait()
        if up_rc != 0 and enc.poll() is None:
            enc.kill()  # nobody is reading its output any more; do not wait for it
        enc_rc = enc.wait()
        enc.stdout.close()
        for t in readers:
            t.join(10)
        enc_err, up_err = errs.get("age", b""), errs.get("up", b"")
        if up_rc != 0:
            raise OffsiteError(f"rclone rcat failed: {up_err.decode(errors='replace').strip()}")
        if enc_rc != 0:
            raise OffsiteError(f"age failed: {enc_err.decode(errors='replace').strip()}")
    remote_size = remote_sizes(cfg).get(remote_name)
    if remote_size != total:
        raise OffsiteError(f"{remote_name}: uploaded {total} bytes but the remote reports {remote_size}")
    return total


def remote_sizes(cfg):
    import json
    rclone = _cmd(cfg, "RCLONE_CMD", "rclone")
    out = _run(rclone + ["lsjson", cfg["BACKUP_REMOTE"]], env=apply_rclone_env(cfg))
    if out.returncode != 0:
        raise OffsiteError(f"rclone lsjson failed: {out.stderr.decode(errors='replace').strip()}")
    return {e["Name"]: e["Size"] for e in json.loads(out.stdout or b"[]") if not e.get("IsDir")}


def newest_archive(output_dir, since):
    found = [os.path.join(output_dir, n) for n in os.listdir(output_dir)
             if n.startswith("evenbooks-backup-") and n.endswith(".tar")]
    found = [p for p in found if os.path.getmtime(p) >= since]
    if not found:
        raise OffsiteError("backup.py produced no archive")
    return max(found, key=os.path.getmtime)


def ping(cfg, suffix="", body=""):
    url = cfg.get("BACKUP_PING_URL")
    if not url:
        return
    try:
        req = urllib.request.Request(url.rstrip("/") + suffix, data=body.encode()[:4000] or None, method="POST")
        urllib.request.urlopen(req, timeout=15).read()
    except Exception as e:  # a failing monitor must not fail the backup
        print(f"warning: ping failed: {e}", file=sys.stderr)


def prune(cfg, now=None, log=print):
    now = now or dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
    rclone = _cmd(cfg, "RCLONE_CMD", "rclone")
    names = list(remote_sizes(cfg))
    doomed = select_delete(names, now, int(cfg.get("BACKUP_KEEP_DAYS", 14)), int(cfg.get("BACKUP_KEEP_MONTHS", 6)))
    for n in doomed:
        out = _run(rclone + ["deletefile", cfg["BACKUP_REMOTE"].rstrip("/") + "/" + n], env=apply_rclone_env(cfg))
        if out.returncode != 0:
            raise OffsiteError(f"could not delete {n}: {out.stderr.decode(errors='replace').strip()}")
        log(f"pruned {n}")
    return doomed


def run_backup(cfg, log=print, info=None):
    info = info if info is not None else {}
    for k in ("BACKUP_AGE_RECIPIENT", "BACKUP_REMOTE"):
        if not cfg.get(k):
            raise OffsiteError(f"{k} is not set")
    if not cfg["BACKUP_AGE_RECIPIENT"].startswith("age1"):
        raise OffsiteError("BACKUP_AGE_RECIPIENT must be an age PUBLIC key (starts with age1); never put the "
                           "private key on this host")
    out_dir = cfg.get("BACKUP_LOCAL_DIR", "/var/backups/evenbooks")
    os.makedirs(out_dir, mode=0o700, exist_ok=True)
    started = dt.datetime.now().timestamp() - 1
    proc = subprocess.run([sys.executable, os.path.join(HERE, "backup.py"), "--project",
                           cfg.get("BACKUP_PROJECT", "evenbooks"), "--output-dir", out_dir, "--no-status"],
                          capture_output=True, text=True)
    if proc.returncode != 0:
        raise OffsiteError("backup.py failed: " + (proc.stderr.strip().splitlines() or ["?"])[-1])
    archive = newest_archive(out_dir, started)
    base = os.path.basename(archive)[: -len(".tar")]
    info["size"] = os.path.getsize(archive)
    try:
        size = upload_encrypted(cfg, archive, base + ".tar.age")
        log(f"uploaded {base}.tar.age ({size} bytes)")
        env_file = cfg.get("BACKUP_ENV_FILE", ".env")
        if os.path.exists(env_file):
            stamp = base.replace("evenbooks-backup-", "")
            upload_encrypted(cfg, env_file, f"evenbooks-env-{stamp}.env.age")
            log(f"uploaded evenbooks-env-{stamp}.env.age")
        else:
            raise OffsiteError(f"{env_file} not found: a restore needs the secrets in it")
    finally:
        os.remove(archive)  # the plaintext archive never stays on the host
    prune(cfg, log=log)
    return base


def restore_test(cfg, identity, object_name=None, log=print):
    import tempfile
    age, rclone = _cmd(cfg, "AGE_CMD", "age"), _cmd(cfg, "RCLONE_CMD", "rclone")
    names = [n for n in remote_sizes(cfg) if NAME_RE.match(n) and n.endswith(".tar.age")]
    if not names:
        raise OffsiteError("no backup archives on the remote")
    name = object_name or max(names, key=parse_stamp)
    if name not in names:
        raise OffsiteError(f"{name} is not on the remote")
    project = cfg.get("BACKUP_PROJECT", "evenbooks")
    work = tempfile.mkdtemp(prefix="evenbooks-restoretest-", dir=cfg.get("BACKUP_LOCAL_DIR") or None)
    try:
        plain = os.path.join(work, "restore.tar")
        log(f"downloading and decrypting {name}")
        with open(plain, "wb") as dst:
            dl = subprocess.Popen(rclone + ["cat", cfg["BACKUP_REMOTE"].rstrip("/") + "/" + name],
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=apply_rclone_env(cfg))
            dec = subprocess.Popen(age + ["-d", "-i", identity], stdin=dl.stdout, stdout=dst,
                                   stderr=subprocess.PIPE)
            dl.stdout.close()
            dec_err = dec.stderr.read()
            if dec.wait() != 0:
                raise OffsiteError(f"decrypt failed (wrong key?): {dec_err.decode(errors='replace').strip()}")
            if dl.wait() != 0:
                raise OffsiteError("download failed: " + dl.stderr.read().decode(errors="replace").strip())
        proc = subprocess.run([sys.executable, os.path.join(HERE, "restore.py"), plain, "--project", project,
                               "--target-prefix", "restoretest_", "--storage-volume", "restoretest_garage",
                               "--force"], capture_output=True, text=True)
        print(proc.stdout.strip())
        ok = proc.returncode == 0 and "verify: OK" in proc.stdout
        if not ok:
            print(proc.stderr.strip()[-800:], file=sys.stderr)
        if not ok:
            raise OffsiteError("restore test FAILED")
        log(f"restore test OK for {name}")
    finally:
        try:
            cleanup_restore_test(project, log)
        except Exception as e:  # never mask the real failure; say what is left to remove by hand
            print(f"warning: cleanup of restoretest_* failed: {e}", file=sys.stderr)
        shutil.rmtree(work, ignore_errors=True)


def cleanup_restore_test(project, log=print):
    """Drop the restoretest_* databases and volume that restore-test created (nothing else)."""
    sys.path.insert(0, HERE)
    import backup
    mysql = backup.DockerMysql(backup.find_container(project, "mysql"))
    for (db,) in mysql.query("SELECT schema_name FROM information_schema.schemata "
                             "WHERE schema_name LIKE 'restoretest\\_%';"):
        mysql.drop_database(db)
        log(f"dropped {db}")
    subprocess.run(["docker", "volume", "rm", "restoretest_garage"], capture_output=True)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("command", choices=["run", "prune", "restore-test"])
    p.add_argument("--config", default="/etc/evenbooks/backup.env")
    p.add_argument("--identity", help="age private key file (restore-test only; keep it off the host)")
    p.add_argument("--object", help="archive name to test (default: newest)")
    a = p.parse_args(argv)
    if a.command == "run":  # "failed" until this run has fully succeeded (also covers crashes and kills)
        backup_status.write_status(False, None, os.environ.get("BACKUP_STATUS_DIR"))
    cfg = load_config(a.config)
    if a.command == "run" and cfg.get("BACKUP_STATUS_DIR") != os.environ.get("BACKUP_STATUS_DIR"):
        backup_status.write_status(False, None, cfg.get("BACKUP_STATUS_DIR"))
    cfg.setdefault("BACKUP_REMOTE", "")
    info = {}
    try:
        if not cfg["BACKUP_REMOTE"]:
            raise OffsiteError("BACKUP_REMOTE is not set")
        if a.command == "run":
            run_backup(cfg, info=info)
            ping(cfg)
        elif a.command == "prune":
            prune(cfg)
        else:
            if not a.identity:
                raise OffsiteError("restore-test needs --identity KEYFILE")
            restore_test(cfg, a.identity, a.object)
    except (OffsiteError, OSError) as e:
        print(f"offsite backup failed: {e}", file=sys.stderr)
        if a.command == "run":
            ping(cfg, "/fail", str(e))
        return 1
    if a.command == "run":
        backup_status.write_status(True, info.get("size"), cfg.get("BACKUP_STATUS_DIR"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
