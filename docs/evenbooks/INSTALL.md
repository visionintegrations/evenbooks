# Installing Evenbooks (self-hosted, Docker Compose)

Evenbooks runs as a Docker Compose stack. You need a Linux host (or any machine with Docker Engine 24+ and the
`docker compose` plugin), about 4 GB of RAM, git and Python 3.9+ (for the backup scripts).

## What runs

`docker-compose.prod.yml` defines the services and `docker-compose.evenbooks.yml` is an overlay that swaps in the
Evenbooks images.

| Service              | What it does                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `proxy`              | Envoy. Port 80: `/api` to `server`, the rest to `webapp`. Preview port 8080: `/api` to `server`, the rest to `web`. |
| `server`             | The API (`EVENBOOKS_SERVER_IMAGE`).                                                                                 |
| `webapp`             | The classic web front end, served on port 80 (`EVENBOOKS_WEBAPP_IMAGE`).                                            |
| `web`                | The new web app, served on the preview port 8080 for now (`EVENBOOKS_WEB_IMAGE`).                                   |
| `database_migration` | One-shot job: runs the system and then all tenant migrations from the server image, then exits.                     |
| `mysql`              | MariaDB 10.2 (built from `docker/mariadb`): the system DB plus one DB per company.                                  |
| `redis`              | Queues and cache.                                                                                                   |
| `garage`             | S3-compatible storage for uploaded files (attachments, logos).                                                      |
| `clickhouse`         | Analytics store (derived from the ledger).                                                                          |
| `gotenberg`          | PDF rendering.                                                                                                      |

Never start the `auto-update` service in `docker-compose.prod.yml`. It runs Watchtower, which would replace the
Evenbooks images with upstream Bigcapital ones. Start services by name, as shown below.

## 1. Get the compose files

The compose files reference files in the repository (`docker/envoy`, `docker/mariadb`, `docker/redis`, `docker/garage`),
so check out the release tag you want to run:

```bash
git clone https://github.com/visionintegrations/evenbooks.git
cd evenbooks
git checkout v1.0.0        # the release you are installing
cp .env.example .env
```

## 2. Choose the images

Release images are published to GHCR by `.github/workflows/release-images.yml`:

- `ghcr.io/visionintegrations/evenbooks-server:<version>`
- `ghcr.io/visionintegrations/evenbooks-web:<version>` (the new web app)
- `ghcr.io/visionintegrations/evenbooks-webapp:<version>` (the classic web app)

Tags: `<version>` (e.g. `1.0.0`), `<major>.<minor>` (e.g. `1.0`), `latest` and `sha-<short>`. Pin an exact version
so upgrades only happen when you choose. Add these lines to `.env` (Compose reads `.env` for `${...}` interpolation):

```bash
EVENBOOKS_SERVER_IMAGE=ghcr.io/visionintegrations/evenbooks-server:1.0.0
EVENBOOKS_WEB_IMAGE=ghcr.io/visionintegrations/evenbooks-web:1.0.0
EVENBOOKS_WEBAPP_IMAGE=ghcr.io/visionintegrations/evenbooks-webapp:1.0.0
```

If the packages are private, log in first: `docker login ghcr.io` with a token that has `read:packages`.

To build the images yourself instead, build from git (not the working tree):

```bash
git archive HEAD | docker build -f packages/server/Dockerfile -t evenbooks/server:dev -
git archive HEAD | docker build -f packages/web/Dockerfile -t evenbooks/web:dev -
git archive HEAD | docker build -f packages/webapp/Dockerfile -t evenbooks/webapp:dev -
```

Those are the default image names in the overlay, so you can then leave the three variables unset. The web image
takes optional build arguments: `--build-arg VITE_FEEDBACK_URL=...` and `--build-arg VITE_DOCS_URL=...` point the
Help menu at your own help desk.

## 3. Fill in `.env`

`.env` is the single source of truth: `server` and `database_migration` load it with `env_file`, and the infrastructure
services read their values from it by interpolation. Every variable is documented in `.env.example`. Keep `.env` out
of git and back it up somewhere safe: the backup scripts do not include it.

Required before the first start:

| Variable                 | Value                                                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `APP_JWT_SECRET`         | `openssl rand -base64 48`. Compose refuses to start the server without it.                                                 |
| `CLICKHOUSE_PASSWORD`    | `openssl rand -base64 32`. Compose refuses to start without it.                                                            |
| `DB_USER`, `DB_PASSWORD` | The application's MariaDB user, created on the first start of `mysql`.                                                     |
| `DB_ROOT_PASSWORD`       | MariaDB root password. Change the example value.                                                                           |
| `SYSTEM_DB_NAME`         | System database name. Keep `bigcapital_system` unless you have a reason not to.                                            |
| `GARAGE_RPC_SECRET`      | `openssl rand -hex 32` (64 hex characters).                                                                                |
| `GARAGE_ADMIN_TOKEN`     | Any long random string, e.g. `openssl rand -base64 32`.                                                                    |
| `BASE_URL`               | The public URL users open, e.g. `https://books.example.com`. Used in emails and links, and as the default WebAuthn origin. |

`DB_HOST`, `REDIS_HOST`, `CLICKHOUSE_HOST`, `GOTENBERG_URL`, `GOTENBERG_DOCS_URL` and the other service addresses are overridden by the compose file, so their
values in `.env` do not matter for this stack.

Set after first run or when you need them:

- `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`: from the Garage setup in step 5. Keep `S3_ENDPOINT=http://garage:3900`,
  `S3_BUCKET=bigcapital`, `S3_FORCE_PATH_STYLE=true`, `S3_REGION=garage`.
- `MAIL_HOST`, `MAIL_PORT`, `MAIL_USERNAME`, `MAIL_PASSWORD`, `MAIL_SECURE`, `MAIL_FROM_NAME`, `MAIL_FROM_ADDRESS`:
  SMTP for invitations, password resets and sending invoices.
- `SIGNUP_DISABLED`, `SIGNUP_ALLOWED_DOMAINS`, `SIGNUP_ALLOWED_EMAILS`, `SIGNUP_EMAIL_CONFIRMATION`: who may create an
  account. Once your own account exists, consider `SIGNUP_DISABLED=true` and invite users from inside the app.
- `EVENBOOKS_MAX_COMPANIES_PER_USER` (default 25, `0` = no limit): how many companies one user may own. Only adding a
  company is limited; a user at the limit keeps full use of their companies. `SIGNUP_DISABLED` does not stop existing
  users from adding companies: set `1` to allow no second company.
- `TWO_FACTOR_ENCRYPTION_KEY` (`openssl rand -base64 32`): encrypts users' TOTP secrets. Without it a key derived
  from `APP_JWT_SECRET` is used, so rotating the JWT secret would lock out users with 2FA. Set it before users
  enable two-factor sign-in. **Required in production:** with `NODE_ENV=production` and any two-step data stored, the
  server refuses to start without it (`TWO_FACTOR_REQUIRE_ENCRYPTION_KEY=false` turns that into a warning). Back it
  up with your other secrets: losing it locks every two-step user out (only recovery codes still work). If users set
  up two-step before you set the key, set it and then move their secrets to it:
  `docker compose exec server node dist/cli.js ob:two-factor:reencrypt` (add `--dry-run` to only count). To rotate
  the key later, put the old one in another variable, e.g. `OLD_TWO_FACTOR_KEY`, set the new one, and run the same
  command with `--old-key-env OLD_TWO_FACTOR_KEY`.
- `TAX_ID_ENCRYPTION_KEY` (`openssl rand -base64 32`): encrypts vendor tax IDs (EIN/SSN) for 1099 tracking. There
  is no fallback key: while it is empty the server refuses to store tax IDs (it never stores them in plain text), and
  the 1099 flag and reports still work with masked or missing IDs. Keep it out of git and back it up with your other
  secrets. Changing it later makes the stored IDs unreadable, and they have to be entered again.
- `PUBLIC_PROXY_PORT`: the host port the proxy publishes (default 80). See TLS below.
- Telemetry stays off unless you set it: leave `POSTHOG_API_KEY` and `NEW_RELIC_LICENSE_KEY` empty.

## 4. Start the stack

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.evenbooks.yml up -d \
  redis mysql garage clickhouse gotenberg database_migration server webapp web proxy
```

On the first start MariaDB creates the system database and the application user. `database_migration` retries the
system migration for about two minutes while MariaDB starts, then migrates every tenant and exits. Check it:

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.evenbooks.yml logs database_migration
docker compose -f docker-compose.prod.yml -f docker-compose.evenbooks.yml ps
```

The server is healthy when `ps` shows `(healthy)` (its health check calls `/api/system_db`).

### Try the new web app (preview)

Port 80 serves the classic app. The new web app (`web`) is served by Envoy's preview listener on container port
8080, which the stack does not publish. To try it, publish it in a `docker-compose.override.yml` of your own (keep
it on loopback or behind your TLS proxy):

```yaml
services:
  proxy:
    ports:
      - "127.0.0.1:8080:8080"
```

Add `-f docker-compose.override.yml` to your compose commands, run `up -d web proxy` (`proxy` does not start `web`
for you), then open `http://127.0.0.1:8080`.
Both apps use the same server and the same accounts. Emailed links to customer pages (`/invoice/...`,
`/estimate/...`, `/portal/...`) only work on a host that serves the new app: until the new app moves to port 80, set
`OB_PORTAL_BASE_URL` to a public `https://` URL that reaches the preview port 8080 (through your TLS proxy). Never
use a loopback address such as `http://127.0.0.1:8080`: customers open these links from their own machines.

## 5. Set up file storage (once)

Garage needs a layout, an access key and a bucket before uploads work. The Garage image has no shell, so call its
CLI directly:

```bash
DC="docker compose -f docker-compose.prod.yml -f docker-compose.evenbooks.yml"
$DC exec garage /garage status                       # note the node ID
$DC exec garage /garage layout assign <node-id> -z dc1 -c 10G
$DC exec garage /garage layout apply --version 1
$DC exec garage /garage key create bigcapital        # prints Key ID and Secret key
$DC exec garage /garage bucket create bigcapital
$DC exec garage /garage bucket allow --read --write --owner --key bigcapital --bucket bigcapital
```

Put the Key ID and Secret key into `.env` as `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`, then recreate the server
so it picks them up: `$DC up -d server`.

## 6. First run

Open `BASE_URL` and choose **Sign up**. The first sign-up creates your user and walks you through creating your
company; creating it builds that company's database and runs its migrations. Then:

1. Turn on two-factor sign-in for your user.
2. Restrict sign-ups (`SIGNUP_DISABLED=true`, then `$DC up -d server`) and invite the rest of your team from the app.
3. Take a first backup (see `UPGRADE.md`) and schedule it, e.g. nightly with cron. Keep `--output-dir` outside
   the checkout. The script stops `server` and `garage` for the few seconds the file storage copy takes and starts
   them again, so schedule it outside working hours:
   `0 2 * * * cd /srv/evenbooks && python3 scripts/evenbooks/backup.py --output-dir /srv/backups`.

## TLS behind a reverse proxy

The bundled Envoy proxy only serves plain HTTP on port 80; `PUBLIC_PROXY_SSL_PORT` is mapped but nothing listens on
it. Terminate TLS in front of the stack:

1. Publish the proxy on loopback only: `PUBLIC_PROXY_PORT=127.0.0.1:8080`.
2. Set `BASE_URL=https://books.example.com` and recreate the server.
3. Point your TLS proxy at `http://127.0.0.1:8080`. With Caddy (automatic certificates):

   ```text
   books.example.com {
       reverse_proxy 127.0.0.1:8080
   }
   ```

   With nginx:

   ```nginx
   server {
       listen 443 ssl http2;
       server_name books.example.com;
       ssl_certificate     /etc/letsencrypt/live/books.example.com/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/books.example.com/privkey.pem;
       client_max_body_size 25m;   # attachments and imports
       location / {
           proxy_pass http://127.0.0.1:8080;
           proxy_set_header Host $host;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto https;
       }
   }
   ```

Security keys and passkeys (WebAuthn) only work over HTTPS. They take their relying-party ID and allowed origin
from `BASE_URL`; set `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN` only if users reach the app on more than one origin.

Do not publish MariaDB, Redis, Garage or ClickHouse ports: the compose file keeps them on the internal network.

## Next

- Backups, upgrades and rollback: [`UPGRADE.md`](UPGRADE.md).
