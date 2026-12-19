# System admin

A small, read-only API for the person who runs an Evenbooks installation (the operator). It is not for company users.
This first slice has two calls:

- `GET /api/ob/system/companies`: every company on this installation, with its name, creation date, number of members,
  last sign-in and state. It reads the system database only and never opens a company's books.
- `GET /api/ob/system/status`: the Evenbooks version, whether database migrations are up to date, and the result of the
  last backup.

**The web page for it is not built yet.** For now you reach it with an API client.

It is off until you configure it. Nothing is exposed on a default install.

## Settings

Set these in `.env`. The first three are all required; while any is empty or malformed, the whole API stays off.

| Setting                     | Meaning                                                                                                                           |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `SYSTEM_ADMIN_EMAILS`       | Who may use it, as `userId:email`, comma separated. Example: `12:admin@example.com`.                                              |
| `SYSTEM_ADMIN_HOST`         | The host name the admin API is reached by, such as `admin.example.com`. Requests for any other host are refused.                  |
| `SYSTEM_ADMIN_ALLOWED_IPS`  | Addresses allowed in, as comma-separated IPv4 or IPv6 ranges, such as `203.0.113.7/32`. A range of all addresses is not accepted. |
| `SYSTEM_BACKUP_STATUS_FILE` | Optional. Path, inside the server container, of the status file the backup job writes. Empty shows backup status as unknown.      |
| `EVENBOOKS_VERSION`         | Optional. The release version to show. The compose file passes it on. Empty shows the version as unknown.                         |

## Finding your user id

The id is the number of your row in the `users` table of the system database. Sign in as the user, then ask the
database, for example `SELECT id, email FROM users WHERE email = 'you@example.com';` in the system database
(`bigcapital_system` by default). Both the id and the email must match what you set, so a changed email locks the entry
out until you update the setting.

## Requirements for the admin user

- A verified, active account.
- Two-factor sign-in turned on. A user without it is refused.
- A normal signed-in session. API keys are not accepted.

## When you get a 404

Every refusal looks the same: a plain 404 with no explanation, whether the setting is off, the host or address is not
allowed, or the user is not listed. This is deliberate, so the API does not reveal that it exists.

To find the cause, check from the operator side:

1. The server log at start-up. If the settings are partly set, it names which are empty or malformed.
2. That all three required settings are set and that the server was restarted after the change.
3. That you call the admin host name, and that your public address is in the allowed list.
4. That the user id and email match your account, and that two-factor sign-in is on.
5. The audit table (below): refused attempts by signed-in users are recorded with a reason.

## Cloudflare

Put the admin host name behind your Cloudflare Tunnel (see `DEPLOY_TUNNEL.md`) as its own hostname, and add a rule on
that hostname so only your own address can reach it. Set `SYSTEM_ADMIN_ALLOWED_IPS` to the same address, so the server
checks it too. `TRUST_PROXY` must match the number of proxies in front of the server so the server sees the real client
address. Keep the allowed list as short as you can.

## When your home address changes

If your allowed address is a home connection, it will change from time to time. Over SSH to the server:

1. Edit `.env` and replace the address in `SYSTEM_ADMIN_ALLOWED_IPS`.
2. Restart the server container so it reads the change, for example `docker compose -f docker-compose.evenbooks.yml up -d server`.
3. Update the same address in the Cloudflare rule.

Until you do, you get a 404.

## What the audit records

Table `ob_system_audit` in the system database, one row per use or refusal:

- the user id, email and the address the request came from,
- whether it was allowed or refused, and the time,
- for an allowed call, what was done (`companies.list` or `status.view`),
- for a refusal by a signed-in user, the reason. Repeats of the same refusal are recorded once an hour at most.

A call that cannot be recorded is not answered. The table holds no company data.
