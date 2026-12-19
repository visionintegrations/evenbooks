# Running Evenbooks on a small VPS behind a Cloudflare Tunnel

A step-by-step recipe for one Ubuntu 24.04 server with 4 GB of RAM, reachable only through a Cloudflare Tunnel with
Cloudflare Access in front. The examples use `books.example.com`; replace it with your own name.

What you get:

- **No inbound application port.** The server publishes nothing (not even on loopback). `cloudflared` makes an
  outbound connection to Cloudflare and reaches the stack over the Docker network. The firewall allows SSH only.
- **Cloudflare Access** decides who may even load the page; Evenbooks then asks for its own sign-in.
- **Images are built elsewhere** and copied to the server. Nothing is built on the VPS, and there is no automatic
  update.
- **No telemetry.** Analytics keys stay empty. ClickHouse and the upstream auto-update service never start.
- **Encrypted offsite backups**, encrypted on the server with a public key whose private half never lives there.

The files: `docker-compose.tunnel.yml` (the overlay), and in `scripts/evenbooks/`: `harden_host.sh`, `init_env.py`,
`ship-images.sh`, `garage_init.sh`, `offsite_backup.py`, `systemd/evenbooks-backup.{service,timer}`. Background on
backups and upgrades is in [UPGRADE.md](UPGRADE.md); the general install is in [INSTALL.md](INSTALL.md).

## What you need first

- A VPS: Ubuntu 24.04, 4 GB RAM, 2 vCPU, 40 GB disk or more, with your SSH public key (or a root login you will
  replace with a key in step 1).
- A domain on Cloudflare (free plan is enough) and a Cloudflare Zero Trust account.
- A machine that can build the images (Docker, a clean checkout of this repository). It is not the VPS.
- An SMTP account for outgoing mail (invitations, password resets).
- A storage bucket for backups that `rclone` supports, and `age` on your own computer to make the backup key pair.

## 1. Harden the server

Copy the script over and run it as root. It is safe to run again.

```bash
scp scripts/evenbooks/harden_host.sh root@VPS:/root/
ssh root@VPS 'bash /root/harden_host.sh --user deploy --pubkey-file /root/owner.pub --install-docker --swap 2G'
```

(Put your public key at `/root/owner.pub` first.) It installs the firewall (deny inbound, allow SSH), key-only SSH,
fail2ban, unattended security updates, swap, Docker log rotation and Docker. It checks the key before it turns off
passwords and keeps root login by key until you test the new user from a second terminal:

```bash
ssh deploy@VPS            # works?  then:
sudo bash /root/harden_host.sh --user deploy --pubkey-file /root/owner.pub --disable-root-login
```

Docker writes its own firewall rules, which `ufw` does not filter. That is safe only because the overlay publishes no
port. Never add a `ports:` entry to any service.

## 2. Get the files onto the server

```bash
sudo install -d -o deploy -g deploy /srv/evenbooks
git clone https://github.com/visionintegrations/evenbooks /srv/evenbooks   # or copy a release checkout
cd /srv/evenbooks && git checkout <the tag or commit you are deploying>
```

## 3. Build and ship the images (on your build machine)

```bash
bash scripts/evenbooks/ship-images.sh --host deploy@VPS --build
```

This builds the server, web and classic web images from the committed tree, one at a time, and the small MariaDB and
Redis images, then streams them over SSH (`docker save | gzip | ssh docker load`) and points the `EVENBOOKS_*_IMAGE`
lines in `/srv/evenbooks/.env` at them (a tag per commit). If `.env` does not exist yet it only loads the images;
run the script again after step 4. `--dry-run` prints the plan.

## 4. Create `.env`

On the server, write a small file with the settings that are not secret, then let the script add the secrets:

```bash
cd /srv/evenbooks
install -m 600 /dev/null site.env   # in /srv/evenbooks, owned by deploy, ignored by git
cat > site.env <<'EOF'
BASE_URL=https://books.example.com
MAIL_HOST=smtp.example.com
MAIL_PORT=587
MAIL_SECURE=false
MAIL_USERNAME=smtp-user
MAIL_FROM_NAME=Books
MAIL_FROM_ADDRESS=books@example.com
EOF
python3 scripts/evenbooks/init_env.py --site site.env --signup open --ask MAIL_PASSWORD --cloudflared
```

It generates the JWT, encryption and database secrets, writes `.env` with mode 600, asks for the SMTP password and the
tunnel token without echoing them, and writes the token to `.env.cloudflared` (mode 600). Neither file is in git.
Re-running never replaces a secret that exists: the database passwords are fixed on first start, and the two-factor
and tax-ID keys cannot change without making stored data unreadable. It also sets `TRUST_PROXY=2`, no telemetry keys
and the compose file list, so plain `docker compose` commands in this folder use the overlay.

**Keep a copy of `.env` in your password manager.** A backup is unreadable without its secrets (the nightly job also
ships an encrypted copy, step 9).

## 5. Create the tunnel and the Access policy (Cloudflare dashboard)

1. Zero Trust, Networks, Tunnels: create a tunnel, choose Docker, and copy the token (you gave it to `init_env.py`).
2. Add a public hostname: `books.example.com`, service type HTTP, URL `proxy:80`.
3. Zero Trust, Access, Applications: add a self-hosted application for `books.example.com` with a policy that allows
   only the email addresses (or identity provider group) that should reach it. Without a policy the tunnel is public.
4. Under Security settings, do **not** enable the managed transform that removes visitor IP headers (see step 8).

## 6. Start the stack

```bash
cd /srv/evenbooks
docker compose pull garage gotenberg proxy cloudflared   # the stock images; the rest were shipped in step 3
docker compose up -d redis mysql garage gotenberg
bash scripts/evenbooks/garage_init.sh        # once: file storage layout, bucket and keys written to .env
docker compose up -d database_migration server webapp web proxy cloudflared
docker compose ps                            # everything Up or healthy
```

Open `https://books.example.com`, pass Access, and sign up. **That first account creates the first company.** Then
close sign-up and restart the server:

```bash
python3 scripts/evenbooks/init_env.py --site site.env --signup closed
docker compose up -d server
```

Further people join by invitation from Settings, Users. The invitation email links to
`https://books.example.com/auth/invite/<token>/accept`; the person must also be allowed by the Access policy.

## 7. Check it

```bash
docker ps --format '{{.Names}} {{.Ports}}'   # no 0.0.0.0 and no host port anywhere
docker stats --no-stream                     # an idle stack uses roughly 0.5 GB in total
sudo ss -ltnp | grep -v ':22 '               # nothing else listening
```

Memory limits in the overlay (server 1 GB, MariaDB 1 GB, PDF renderer 768 MB, the rest small) add up to more than
the limits alone suggest only if everything peaks together; the PDF renderer is the one bursty service. Swap is the
safety net.

## 8. Check the client address (once)

Rate limits, sign-in throttling and the security log work on the address the server sees. Behind the tunnel that is
the real visitor, because Cloudflare adds it to `X-Forwarded-For`, and the server trusts exactly two proxy hops
(`TRUST_PROXY=2`: Envoy and cloudflared). Sign in through the public name from a phone on mobile data, then look at
the newest sign-in event in Settings, Security (or the `OB_AUTH_EVENTS` table): it must show that phone's public
address, not a `172.x` Docker address. A `172.x` address means every visitor shares one throttle bucket: check the
Cloudflare transform from step 5, and do not raise `TRUST_PROXY`.

## 9. Nightly encrypted offsite backup

On your own computer, make the key pair and keep the private file out of the server:

```bash
age-keygen -o evenbooks-backup.key        # prints the public key (age1...)
```

On the server:

```bash
sudo install -d -m 700 /etc/evenbooks
sudo tee /etc/evenbooks/backup.env >/dev/null <<'EOF'
BACKUP_AGE_RECIPIENT=age1...your-PUBLIC-key...
BACKUP_REMOTE=offsite:your-bucket/evenbooks
BACKUP_PROJECT=evenbooks
BACKUP_ENV_FILE=/srv/evenbooks/.env
BACKUP_PING_URL=
RCLONE_CONFIG_OFFSITE_TYPE=s3
RCLONE_CONFIG_OFFSITE_PROVIDER=...
RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID=...
RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY=...
RCLONE_CONFIG_OFFSITE_ENDPOINT=...
EOF
sudo chmod 600 /etc/evenbooks/backup.env
sudo cp scripts/evenbooks/systemd/evenbooks-backup.* /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now evenbooks-backup.timer
sudo systemctl start evenbooks-backup.service && journalctl -u evenbooks-backup -n 20
```

**Use a current `rclone`.** Ubuntu 24.04 packages 1.60.1, whose uploads Cloudflare R2 rejects with `501 Not Implemented`.
Install the official build (1.76.1 is known to work) from [rclone.org/downloads](https://rclone.org/downloads/), then
check it with `sudo rclone version`. For R2, set `RCLONE_CONFIG_OFFSITE_PROVIDER=Cloudflare`, and add
`RCLONE_CONFIG_OFFSITE_NO_CHECK_BUCKET=true` when the key is limited to one bucket.

The backup runs under systemd, whose `PATH` may find a different `rclone` than your shell does. In
`/etc/evenbooks/backup.env`, set `RCLONE_CMD=<full path>` (for example the output of `command -v rclone`) and, likewise,
`AGE_CMD=<full path>`.

**Make the key pair with a classic `age` key** (`age1...`, as above). Ubuntu 24.04 packages `age` 1.1.1, which cannot
use newer key types.

`BACKUP_PING_URL` is an optional healthchecks-style monitor; a missing ping is your alert. The job stops the server
and file storage for a few seconds while it copies the files, uploads the encrypted archive and an encrypted copy of
`.env`, then prunes (every object from the last 14 days, plus the first of each month for six months).

**Backup status file.** Each run ends by writing `backup-status.json` (result `success` or `failed`, UTC finish time,
archive size; nothing else) for the admin page. `offsite_backup.py run` writes the final result, so a failed upload after
a good local backup is `failed`; a plain `backup.py` run writes its own (`--no-status` skips it). The directory is
`BACKUP_STATUS_DIR` (in `backup.env` and in `.env` for compose), default `/var/lib/evenbooks/backup-status`, or
`--status-dir` for `backup.py`. The file is replaced atomically and is world-readable. The compose file mounts that
directory read-only into the server and sets `SYSTEM_BACKUP_STATUS_FILE`. The file says `failed` while a backup is running and `success` only after everything has finished, so a crash,
kill or timeout never leaves an old `success` behind. If the status cannot be written you get a
warning and the backup's own exit code is unchanged.

**Test a restore every month, from your own computer's key** (copy the key to the server for the test, delete it
after):

```bash
sudo python3 scripts/evenbooks/offsite_backup.py restore-test --identity /root/evenbooks-backup.key
```

It restores the newest archive next to the live data under `restoretest_` names, compares row counts and file
checksums, and removes what it created. It never touches live data.

## Update

1. Back up first: `sudo systemctl start evenbooks-backup.service` (or `python3 scripts/evenbooks/backup.py --output-dir /var/backups/evenbooks`).
2. On the build machine, check out the new tag and run `bash scripts/evenbooks/ship-images.sh --host deploy@VPS --build`.
   Note the tag it printed.
3. On the server: `git -C /srv/evenbooks fetch && git -C /srv/evenbooks checkout <tag>` (the compose files and
   scripts come from the checkout), then:

```bash
cd /srv/evenbooks
docker compose up -d database_migration server webapp web proxy   # recreates what changed; migrations run first
docker compose ps && docker compose logs --tail 30 server
```

There is no automatic update. Read the release notes and [UPGRADE.md](UPGRADE.md) before a version that changes the
database.

## Roll back

Images from earlier updates stay on the server, so going back is a one-line change per image. Database migrations
only go forward, so there are two cases:

- **The new version never changed the database** (no migration in the release notes, or the update failed before the
  migration step): set the three `EVENBOOKS_*_IMAGE` lines in `.env` back to the previous tag, check out the
  matching tag, and run the `docker compose up -d database_migration server webapp web proxy` line again.
- **It did change the database:** restore the backup you took in Update step 1 (below), with the old images.

## Restore from a backup

For a rebuilt server, or to go back before a bad update. Use the same compose project name.

```bash
# on your computer, fetch and decrypt (private key stays with you):
rclone cat offsite:your-bucket/evenbooks/evenbooks-backup-<stamp>.tar.age | age -d -i evenbooks-backup.key > backup.tar
rclone cat offsite:your-bucket/evenbooks/evenbooks-env-<stamp>.env.age    | age -d -i evenbooks-backup.key > env.restored
ssh deploy@VPS 'install -d -m 700 ~/restore'     # outside the repo
scp backup.tar env.restored deploy@VPS:restore/   # then delete both locally
```

On a fresh server, do steps 1 to 3 (files and images) and install `env.restored` as `.env` (`install -m 600 ~/restore/env.restored /srv/evenbooks/.env`) and write
`.env.cloudflared` again; the tunnel token is not in the backup). Then:

```bash
cd /srv/evenbooks
docker compose up -d mysql garage                   # only these two
docker compose stop garage
python3 scripts/evenbooks/restore.py ~/restore/backup.tar --force
docker compose up -d redis gotenberg garage database_migration server webapp web proxy cloudflared
```

`restore.py` verifies the archive checksums first and the row counts after, and prints `verify: OK`. **If you restore
into a project name different from the one that made the backup (for example to rehearse on another machine that has
the original running), always add `--storage-volume <project>_garage`: without it the files go to the archive's
original volume name.** It refuses a non-empty target unless you pass `--force`.

Delete `~/restore` from the server afterwards (`shred -u ~/restore/* && rmdir ~/restore`).

## What is not covered

- Cloudflare itself: tunnel, hostname and Access policy live in the dashboard and are not backed up by this kit.
  Write down the hostname and the policy.
- A backup bucket you cannot read is not a backup: run the monthly restore test.
- Image signing: images are copied from your build machine over SSH; protect that machine and key.
