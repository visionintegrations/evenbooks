"""Write the small status file the admin page reads (last backup result, time and size).

Directory: --status-dir, else $BACKUP_STATUS_DIR, else /var/lib/evenbooks/backup-status. The file is
backup-status.json inside it. It holds only the result, a UTC time and a size: no paths, hosts or error text.
The file is replaced atomically (temp file in the same directory, then os.replace) and is world-readable so the
server container's user can read it. While a run is in progress the file says `failed`; `success` is written only as the last step.
A failure to write it is only a warning; callers keep their own exit code.
"""
import datetime as dt
import json
import os
import sys
import tempfile

FORMAT = "evenbooks-backup-status"
FORMAT_VERSION = 1
FILE_NAME = "backup-status.json"
DEFAULT_DIR = "/var/lib/evenbooks/backup-status"


def status_dir(explicit=None):
    return explicit or os.environ.get("BACKUP_STATUS_DIR") or DEFAULT_DIR


def write_status(success, size_bytes=None, directory=None, now=None):
    """Return True when written; never raises."""
    tmp = None
    try:
        d = status_dir(directory)
        if os.path.isdir(d):
            if os.stat(d).st_mode & 0o005 != 0o005:
                print("warning: the backup status directory is not readable by other users", file=sys.stderr)
        else:
            os.makedirs(d, mode=0o755, exist_ok=True)
            os.chmod(d, 0o755)  # independent of the umask
        now = now or dt.datetime.now(dt.timezone.utc)
        doc = {"format": FORMAT, "format_version": FORMAT_VERSION,
               "result": "success" if success else "failed",
               "finished_at": now.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
               "size_bytes": int(size_bytes) if size_bytes is not None else None}
        fd, tmp = tempfile.mkstemp(prefix=".backup-status-", suffix=".tmp", dir=d)
        with os.fdopen(fd, "w") as f:
            json.dump(doc, f)
            f.write("\n")
        os.chmod(tmp, 0o644)
        os.replace(tmp, os.path.join(d, FILE_NAME))
        return True
    except Exception:  # noqa: BLE001 - status is best effort; the backup's own result must stand
        print("warning: could not write the backup status file", file=sys.stderr)
        if tmp:
            try:
                os.remove(tmp)
            except OSError:
                pass
        return False
