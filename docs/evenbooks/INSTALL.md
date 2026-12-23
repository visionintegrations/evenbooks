# Installing Evenbooks (self-hosted, Docker Compose)

Evenbooks runs as a Docker Compose stack. You need a Linux host (or any machine with Docker Engine 24+ and the
`docker compose` plugin), about 4 GB of RAM, git and Python 3.9+ (for the backup scripts).

## What runs

`docker-compose.prod.yml` defines the services and `docker-compose.evenbooks.yml` is an overlay that swaps in the
Evenbooks images.

| Service              | What it does                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| `proxy`              | Envoy on port 80: `/api` to `server`, `/classic/` to `webapp`, the rest to `web`.               |
| `server`             | The API (`EVENBOOKS_SERVER_IMAGE`).                                                             |
| `web`                | The web app, served at `/` (`EVENBOOKS_WEB_IMAGE`).                                             |
| `webapp`             | The classic web front end, served at `/classic` until it is removed (`EVENBOOKS_WEBAPP_IMAGE`). |
| `database_migration` | One-shot job: runs the system and then all tenant migrations from the server image, then exits. |
| `mysql`              | MariaDB 10.2 (built from `docker/mariadb`): the system DB plus one DB per company.              |
| `redis`              | Queues and cache.                                                                               |
| `garage`             | S3-compatible storage for uploaded files (attachments, logos).                                  |
| `clickhouse`         | Analytics store (derived from the ledger).                                                      |
| `gotenberg`          | PDF rendering.                                                                                  |

Never start the `auto-update` service in `docker-compose.prod.yml`. It runs Watchtower, which would replace the
Evenbooks images with the upstream engine's ones. Start services by name, as shown below.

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
- `ghcr.io/visionintegrations/evenbooks-web:<version>` (the web app)
- `ghcr.io/visionintegrations/evenbooks-webapp:<version>` (the classic web app, served at `/classic`)

Tags: `<version>` (e.g. `1.0.0`), `<major>.<minor>` (e.g. `1.0`), `latest` and `sha-<short>`. Pin an exact version
so upgrades only happen when you choose. With nothing set, the overlay runs the three images of the release in
`EVENBOOKS_VERSION`, whose default is the release your compose files come from. To pin explicitly, add these lines
to `.env` (Compose reads `.env` for `${...}` interpolation), or set only `EVENBOOKS_VERSION=1.0.0`:

> The overlay's default tag, `1.0.0`, can be pulled only once that release is published. Until then, set
> `EVENBOOKS_VERSION` or the three `EVENBOOKS_*_IMAGE` variables to a tag that exists, or to images you built
> yourself (below); otherwise `pull` and `up` fail.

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

Then point the three variables at them (`EVENBOOKS_SERVER_IMAGE=evenbooks/server:dev` and so on). Left unset, the
overlay uses the GHCR images of the release in `EVENBOOKS_VERSION` (an exact version; the overlay's default is the
release the compose files come from, never `latest`; `1.0.0` until the first release is published, and that tag
cannot be pulled before then). The web image takes optional build arguments:
`--build-arg VITE_FEEDBACK_URL=...` and `--build-arg VITE_DOCS_URL=...` point the Help menu at your own help desk.
The classic image is built for `/classic/`, where Envoy serves it.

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
  company is limited; a user at the limit keeps full use of their companies. Set `1` to allow no second company.
  `SIGNUP_DISABLED=true` does not stop signed-in users from adding companies.
- `TWO_FACTOR_ENCRYPTION_KEY` (`openssl rand -base64 32`): encrypts users' TOTP secrets. Without it a key derived
  from `APP_JWT_SECRET` is used, so rotating the JWT secret would lock out users with 2FA. Set it before users
  enable two-factor sign-in. **Required in production:** with `NODE_ENV=production` and any two-step data stored, the
  server refuses to start without it (`TWO_FACTOR_REQUIRE_ENCRYPTION_KEY=false` turns that into a warning). Back it
  up with your other secrets: losing it locks every two-step user out (only recovery codes still work). If users set
  up two-step before you set the key, set it and then move their secrets to it:
  `docker compose exec server node packages/server/dist/cli.js ob:two-factor:reencrypt` (add `--dry-run` to
  only count). To rotate the key later, put the old one in another variable, e.g. `OLD_TWO_FACTOR_KEY`, set the new
  one, and run the same command with `--old-key-env OLD_TWO_FACTOR_KEY`.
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

### The web app and the classic app

`BASE_URL` opens the web app. The classic app is at `BASE_URL/classic` until it is removed; both use the same
server and the same accounts. Signing in on the web app also signs you in to `/classic`, and signing out of the web
app signs you out of both. Serve both on the same scheme (https in production).

Emailed links to customer pages (`/invoice/...`, `/estimate/...`, `/portal/...`), password resets and invitations
open the web app at `BASE_URL`, so `OB_PORTAL_BASE_URL` is no longer needed; set it only to send customer links to a
different host. Never use a loopback address there: customers open these links from their own machines.

Links that only the classic app handles still work: Envoy redirects `/payment/...` (online payment links),
`/preferences/...` (except `/preferences/security`) and `/items/...` to `/classic/...`, and classic's
`/auth/login`, `/auth/register` and `/auth/register/verify` to the web app's `/login`, `/signup` and `/verify-email`.
Google sign-in returns to the web app (`/auth/google/callback`), and so does the Google re-confirmation
(`/preferences/security`).

### When an invitation says to contact the administrator

Somebody who is invited to a company and already has a login sometimes sees "contact the administrator" instead of
a way to accept. Their login has two-step sign-in or a passkey, and Evenbooks has no record yet that its email is
theirs. Whoever runs the server can solve it.

1. Look the login up. This lists every login whose email is not proven yet, with its id, email, companies, whether it
   is active, whether it has two-step sign-in or a passkey, whether a Google account is linked, and how many API keys
   it has. Invitations that nobody accepted yet are only counted:

   ```bash
   docker compose exec server node packages/server/dist/cli.js users:email-proof
   ```

2. Check with the person, by phone or face to face, that the email and the login are theirs, and that they set up
   everything on it: the two-step sign-in or passkey, the linked Google account and the API keys. Don't rely on the
   invitation or on a message from an address you don't know.
3. Then do one of these:

   - **They can sign in, and all of it is theirs.** Mark the email as proven. Try it without
     `--apply` first: it shows what would change and saves nothing. After that they sign in as usual and accept the
     invitation. Their password, sessions and two-step sign-in stay as they are; password reset links they haven't
     used stop working.

     ```bash
     docker compose exec server node packages/server/dist/cli.js users:email-proof --email ann@example.com --keep-access
     docker compose exec server node packages/server/dist/cli.js users:email-proof --email ann@example.com --keep-access --apply
     ```

     `--keep-access` says the person confirmed that the two-step sign-in or passkey, the linked Google account and the
     API keys are theirs. Without it, a login that has any of these is refused.

   - **They can't sign in any more, or something on the login isn't theirs.** Turn two-step sign-in off. This also
     removes the passkeys and recovery codes, signs the login out everywhere and ends its API keys. After that the
     invitation link lets them choose a new password, which also removes the linked Google account.

     ```bash
     docker compose exec server node packages/server/dist/cli.js users:two-factor:disable --email ann@example.com
     ```

An invitation is valid for 24 hours, so send a new one if it has expired. Repeat `--email` to mark more logins at
once. An email that has no login, only an invitation, or an inactive login is reported and skipped, and the command then ends with an
error. Running it again changes nothing for logins that are already proven.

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
$DC exec garage /garage bucket allow --read --write --owner --key bigcapital bigcapital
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
