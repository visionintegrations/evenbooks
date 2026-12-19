"""Create or update a deployment's .env from .env.example with fresh secrets, without printing any of them.

Usage:
  python3 scripts/evenbooks/init_env.py --site site.env [--signup open|closed] [--ask MAIL_PASSWORD ...] [--env .env]

  --site FILE   KEY=VALUE lines with the site's non-secret settings (BASE_URL, MAIL_HOST, ...). They always win.
  --signup      open: SIGNUP_DISABLED=false (only while creating the first company); closed: SIGNUP_DISABLED=true.
                Re-run with the other value to switch; nothing else changes.
  --ask KEY     read this value from the terminal without echo (e.g. the SMTP password) when it is still empty.
  --cloudflared write the tunnel token (asked without echo) to .env.cloudflared as TUNNEL_TOKEN=...

Idempotent: a secret that is already set in .env is never replaced (the database passwords are fixed on the first
start and rotating the 2FA or tax-ID keys makes stored data unreadable). The file is written with mode 0600.
Stdlib only.
"""
import argparse
import base64
import getpass
import os
import re
import secrets
import sys
import tempfile

GENERATED = {
    "APP_JWT_SECRET": lambda: base64.b64encode(secrets.token_bytes(48)).decode(),
    "TWO_FACTOR_ENCRYPTION_KEY": lambda: base64.b64encode(secrets.token_bytes(32)).decode(),
    "TAX_ID_ENCRYPTION_KEY": lambda: base64.b64encode(secrets.token_bytes(32)).decode(),
    "CLICKHOUSE_PASSWORD": lambda: secrets.token_urlsafe(24),
    "DB_PASSWORD": lambda: secrets.token_urlsafe(24),
    "DB_ROOT_PASSWORD": lambda: secrets.token_urlsafe(24),
    "GARAGE_RPC_SECRET": lambda: secrets.token_hex(32),
    "GARAGE_ADMIN_TOKEN": lambda: secrets.token_urlsafe(32),
}
# Fixed for this deployment shape (docker-compose.tunnel.yml); the site file can still override them.
DEFAULTS = {
    "DB_USER": "bigcapital",
    "TWO_FACTOR_ISSUER": "Evenbooks",
    "TRUST_PROXY": "2",
    "CLICKHOUSE_ENABLED": "false",
    "POSTHOG_API_KEY": "",
    "NEW_RELIC_LICENSE_KEY": "",
    "COMPOSE_PROJECT_NAME": "evenbooks",
    "COMPOSE_FILE": "docker-compose.prod.yml:docker-compose.evenbooks.yml:docker-compose.tunnel.yml",
}


def parse_kv(text):
    out = {}
    for line in text.splitlines():
        m = re.match(r"^([A-Z][A-Z0-9_]*)=(.*)$", line.strip())
        if m:
            out[m.group(1)] = m.group(2).strip().strip("'\"")
    return out


def build(example_text, existing, site, signup=None, asked=None):
    """Return the new .env text. existing/site/asked are dicts; example_text is .env.example."""
    values = dict(existing)
    for k, gen in GENERATED.items():
        if not values.get(k):
            values[k] = gen()
    for k, v in DEFAULTS.items():
        values.setdefault(k, v)
    values.update(site)
    for k, v in (asked or {}).items():
        if v:
            values[k] = v
    if signup:
        values["SIGNUP_DISABLED"] = "false" if signup == "open" else "true"
    for k, v in values.items():
        if re.search(r"[\r\n]", v):
            raise ValueError(f"{k}: value contains a newline")
    out, seen = [], set()
    for line in example_text.splitlines():
        m = re.match(r"^([A-Z][A-Z0-9_]*)=", line)
        if m and m.group(1) in values and m.group(1) not in seen:
            seen.add(m.group(1))
            out.append(f"{m.group(1)}={values[m.group(1)]}")
        else:
            out.append(line)
    extra = [k for k in values if k not in seen]
    if extra:
        out += ["", "# Added by init_env.py"] + [f"{k}={values[k]}" for k in extra]
    return "\n".join(out) + "\n"


def write_private(path, text):
    """Write via a 0600 temp file in the same directory, then replace: a crash never leaves a half-written file."""
    directory = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(prefix=".tmp-" + os.path.basename(path) + "-", dir=directory)
    try:
        os.chmod(tmp, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--site", required=True)
    p.add_argument("--env", default=".env")
    p.add_argument("--example", default=os.path.join(os.path.dirname(__file__), "..", "..", ".env.example"))
    p.add_argument("--signup", choices=["open", "closed"])
    p.add_argument("--ask", action="append", default=[])
    p.add_argument("--cloudflared", action="store_true")
    a = p.parse_args(argv)
    with open(a.site, encoding="utf-8") as f:
        site = parse_kv(f.read())
    for needed in ("BASE_URL",):
        if not site.get(needed, "").startswith("https://"):
            print(f"{needed} must be an https:// URL in {a.site}", file=sys.stderr)
            return 1
    existing = {}
    if os.path.exists(a.env):
        with open(a.env, encoding="utf-8") as f:
            existing = parse_kv(f.read())
    asked = {}
    for k in a.ask:
        if not existing.get(k) and not site.get(k):
            asked[k] = getpass.getpass(f"{k} (hidden): ").strip()
    with open(a.example, encoding="utf-8") as f:
        text = build(f.read(), existing, site, a.signup, asked)
    write_private(a.env, text)
    print(f"wrote {a.env} (mode 600); secrets are not shown")
    if a.cloudflared:
        token = getpass.getpass("Cloudflare tunnel token (hidden): ").strip()
        if not token:
            print("no token entered; .env.cloudflared not written", file=sys.stderr)
            return 1
        write_private(os.path.join(os.path.dirname(os.path.abspath(a.env)), ".env.cloudflared"),
                      f"TUNNEL_TOKEN={token}\n")
        print("wrote .env.cloudflared (mode 600)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
