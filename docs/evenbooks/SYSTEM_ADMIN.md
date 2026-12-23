# System admin

A small API for the person who runs an Evenbooks installation (the operator). It is not for company users.
It has these calls:

- `GET /api/ob/system/companies`: every company on this installation, with its name, creation date, number of members,
  last sign-in, state, and whether it is suspended. It reads the system database only and never opens a company's books.
- `GET /api/ob/system/status`: the Evenbooks version, whether database migrations are up to date, and the result of the
  last backup.
- `GET` and `PUT /api/ob/system/company-creation`: whether new companies can be created (see below).
- `GET` and `PUT /api/ob/system/app-name`: the program display name (see "Program name" below).
- `PUT /api/ob/system/companies/:id/suspend` and `/reactivate`: stop and restore access to one company (see below).
- `GET /api/ob/system/people` and the changes under it: every login, its companies and whether it can sign in (see "People"
  below).
- `GET /api/ob/system/feedback` and `POST /api/ob/system/feedback/:id/resend`: the messages users sent, and sending one
  to GitHub again (see below).
- `GET /api/ob/system/mail` and `POST /api/ob/system/mail/test`: how email is set up, the last failures, and a test
  message to yourself (see below).

**The web page** is at `/system` in the new app. Nothing links to it: type the address on the admin host name. It has sections for status, companies (with Suspend and Reactivate), company creation, feedback (with Resend) and email (with a test message). When the server refuses you, the page looks like any unknown address.

The page cannot tell in advance whether `SYSTEM_ADMIN_SUSPEND_ENABLED` is on: the API has no field for it. The first Suspend that the server refuses with `SUSPEND_DISABLED` turns the Suspend buttons off until the page is reloaded. Reactivate always works. It also cannot tell which company is your own, so `OWN_COMPANY` shows after you try.

It is off until you configure it. Nothing is exposed on a default install.

## Settings

Set these in `.env`. The first three are all required; while any is empty or malformed, the whole API stays off.

| Setting                        | Meaning                                                                                                                           |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `SYSTEM_ADMIN_EMAILS`          | Who may use it, as `userId:email`, comma separated. Example: `12:admin@example.com`.                                              |
| `SYSTEM_ADMIN_HOST`            | The host name the admin API is reached by, such as `admin.example.com`. Requests for any other host are refused.                  |
| `SYSTEM_ADMIN_ALLOWED_IPS`     | Addresses allowed in, as comma-separated IPv4 or IPv6 ranges, such as `203.0.113.7/32`. A range of all addresses is not accepted. |
| `SYSTEM_BACKUP_STATUS_FILE`    | Optional. Path, inside the server container, of the status file the backup job writes. Empty shows backup status as unknown.      |
| `SYSTEM_ADMIN_SUSPEND_ENABLED` | Optional. `true` allows suspending a company. Anything else refuses it. Reactivating always works.                                |
| `EVENBOOKS_VERSION`            | Optional. The release version to show. The compose file passes it on. Empty shows the version as unknown.                         |

## Closing company creation

`PUT /api/ob/system/company-creation` with `{ "state": "closed", "reason": "..." }` stops new sign-ups on the whole
installation, at once and without a restart. `"open"` allows them again. A reason of up to 255 characters is required.
Until you set it, company creation is open.

While it is closed:

- sign-up and Google sign-up are refused, and the sign-up page has no form;
- a user who is already signed in can still add another company ("Add a company"), which needs a verified email and stays
  within the company limit and one build at a time;
- existing companies and users are not affected, and a company that was already created can still be set up;
- invitations to an existing company can still be accepted;
- emails and domains in `SIGNUP_ALLOWED_EMAILS` and `SIGNUP_ALLOWED_DOMAINS` are still let in. The sign-up page then keeps its form
  and says that only approved emails are accepted; it never shows the list.

`SIGNUP_DISABLED=true` in `.env` always wins: company creation is closed, and `"open"` is refused with
`FORCED_BY_ENV` until you change `.env` and restart the server. Signed-in users can still add a company.

Both calls answer with:

| Field            | Meaning                                                                             |
| ---------------- | ----------------------------------------------------------------------------------- |
| `state`          | What applies now: `open` or `closed`.                                               |
| `setting`        | What was chosen here: `open` or `closed`, or `unknown` when it cannot be read.      |
| `forced_by_env`  | `true` when `SIGNUP_DISABLED=true` keeps it closed.                                 |
| `has_exceptions` | `true` when `SIGNUP_ALLOWED_EMAILS` or `SIGNUP_ALLOWED_DOMAINS` let some emails in. |

If the server cannot read the setting, it refuses new sign-ups until it can. Signed-in users can still add a company.

## When an owner deletes a company

The company, its database, subscriptions, API keys, invitations, imports and bank connections are deleted.

- Users who are members of another company stay. Those who started in the deleted one start in another company of theirs.
- Users who are in no other company are deleted too, with people who were invited to it and have not accepted. They are
  signed out, and can sign up or be invited again with the same email.
- A system admin whose user is deleted this way gets a new user id when they sign up again. Change the id in
  `SYSTEM_ADMIN_EMAILS` and restart the server, or they have no access.

- A company with a subscription that a payment provider still bills for is refused with
  `WORKSPACE_HAS_ACTIVE_SUBSCRIPTION`. A cancelled subscription counts until its paid period ends. A trial at the
  provider counts too, because it is billed when it ends. A trial that only exists in Evenbooks does not count.
- The deletion is tried up to 5 times, over about 2.5 minutes. If it still fails, nothing is deleted, and the company
  can be used again. A refusal, such as a paid subscription, is not tried again.
- A company that is marked as being deleted while nothing deletes it any more, for example after Redis lost its data, can
  be used again within about 5 minutes. The server checks this at startup and every 5 minutes, and changes nothing while
  it can't read the queue.
- If the database of such a company no longer exists, the company can't be used again. The server queues its deletion
  again instead, once, and tries it up to 10 times over about 85 minutes. A refusal is not tried again. If that fails
  too, the company stays marked, and the server log has the reason. Fix it, suspend and reactivate the company, which
  cancels the deletion, and let the owner ask again.
- If only its database can't be dropped, that is tried again too. After the last failure the server log has an error with
  the name of the database. Check that no company uses it, and drop it by hand.

## Suspending a company

This is off by default. `SYSTEM_ADMIN_SUSPEND_ENABLED=true` allows it, after a restart.

`PUT /api/ob/system/companies/:id/suspend` with `{ "reason": "...", "confirm": "Company name" }` stops access to the
company at once. `PUT /api/ob/system/companies/:id/reactivate`, with the same fields, restores it. No data is changed.

- `:id` is the `id` from the list of companies.
- `reason` is required, up to 255 characters.
- `confirm` is the company's name exactly as the list shows it. For a company without a name, type its id.
- The `organization-id` header is required: the company you are signed in to. You must be a member of it, and you
  cannot suspend it.
- Both are safe to repeat. Suspending a suspended company keeps the first date and reason.

Both answer with the company's `id` and `suspension`: `null`, or `suspended_at` and `reason`. The list of companies has
the same `suspension` field, separate from `state`.

A refused change answers with one of these codes, and is recorded: `REASON_REQUIRED`, `REASON_TOO_LONG`,
`SUSPEND_DISABLED`, `ORGANIZATION_REQUIRED`, `COMPANY_NOT_FOUND`, `OWN_COMPANY`, `CONFIRMATION_MISMATCH`.

While a company is suspended, its members and API keys get a 403 with the code `COMPANY_SUSPENDED`. Members can still
use their other companies. Open dashboards are
disconnected, invitations to the company can't be accepted, and its owner can't inactivate, activate or delete it from
another company. A member of several companies is signed in to one that is not suspended.

Public links of a suspended company (customer portal, shared invoices and estimates, payment links and payment status)
answer 404, the same as a link that is not available, and change nothing. The answer does not say why. They work again
after reactivation. If the server cannot read whether a company is suspended, they answer 503.

Background jobs of a suspended company wait, and run after reactivation; a waiting job looks again every 5 minutes.
Three things differ:

- A deletion of the company that has not started is cancelled, and recorded as `companies.cancel_delete`. After
  reactivation the owner has to ask again. If the deletion is already running, the suspend waits for it and answers
  `COMPANY_NOT_FOUND`.
- Ledger analytics jobs are dropped, and the company's analytics are rebuilt within about 10 minutes of reactivation.
  The company is marked for this in Redis. If that mark is lost, the rebuild waits for the daily run at 03:00 (server
  time).
- A job that does not say which company it is for never runs. After an hour it fails, and is kept with the failed jobs.

Waiting jobs live in Redis only, and `backup.py` does not include Redis. After a restore, or if Redis loses its data,
the jobs that were waiting are gone.

Payment and bank notices that arrive from a provider while a company is suspended are checked, stored, and applied
after the reactivation:

- Nothing changes in the books while the company is suspended. A customer who finishes paying on the provider's page
  has paid, and the payment is posted after the reactivation.
- Each notice is applied once, however often the provider sends it. The notices of one payment are applied in the order
  they happened, also those that arrive while older ones still wait.
- A payment gets the date it was made, or the first open day after it if the books are closed for that date: the day
  after the closing date, or an earlier day in an open period (partial unlock) of the closing date.
  A payment from the older Stripe invoice checkout also moves to the first day that a lock on sales allows.
  It never gets a future date: while the books are closed through today, the notice stays `failed` with the reason
  `BOOKS_CLOSED_THROUGH_TODAY`, and is applied by a retry within 6 hours after the first open day starts.
  A refund is never dated before its payment. If that payment is dated later than today, the refund waits for that
  day in the same way, with the reason `PAYMENT_DATED_IN_FUTURE`.
- A notice that can't be applied is kept and tried again: after a minute at first, then less often, at least every
  6 hours. Reactivating again tries at once. The server log has the provider's event id and a short error code.
- If the server cannot read whether the company is suspended, or cannot store the notice, it answers 503, so the
  provider sends it again.
- Stored notices are in `ob_held_webhooks` in the system database, with only what applying them needs, and are deleted
  once applied. They are never shown.
- The list of companies has `held_events` for each company, with two counts: `waiting`, and `failed` for those that
  could not be applied yet. A `failed` count that stays after a reactivation needs a look at the server log.

The notices about Evenbooks subscriptions (`webhooks/stripe-billing`) are not held. They change the plan of the company
in the system database, never its books, and a plan must stay correct during a suspension.

Stripe's `account.updated` is not held either. It only reports whether a connected Stripe account can take card
payments: it is about the connection, not about a payment, and posts nothing to the books.

## People

`GET /api/ob/system/people` lists every login with its companies, its role in each and its default company. Somebody who was
only invited is not in it. `member_state` is `unknown` when the company is not set up, is being deleted or cannot be read.
`GET /api/ob/system/companies/:id/roles` lists the roles of one company.

Every change takes an optional `reason`, answers `{ "person": ... }`, is recorded and is safe to repeat:

- `PUT /api/ob/system/people/:id/deactivate` with `{ "confirm": "their email" }` closes the login in all companies at once. It
  ends their sessions, API keys and live dashboards. You cannot deactivate yourself, nor the only Admin of a company who can
  sign in (`LAST_ADMIN_REQUIRED`). When a company's database cannot be read, the answer is `COMPANY_NOT_READABLE`.
- `PUT /api/ob/system/people/:id/activate` opens it again. Old sessions and API keys stay ended.
- `PUT /api/ob/system/people/:id/default-company` with `{ "company_id": 12 }` sets where they start after signing in, or
  `null` clears it. The company must be set up, not closed or suspended, and have them as an active member; otherwise the
  answer is `COMPANY_NOT_USABLE`. The same rule holds when they choose their own default.
- `POST /api/ob/system/people/:id/companies` with `{ "company_id": 12, "role_id": 2 }` makes them a member, or an active one
  again if the company deactivated them. A pending invitation of that company to them is used up. When they have not
  confirmed their email the answer is `EMAIL_NOT_CONFIRMED`; send `"accept_unconfirmed_email": true` to add them anyway.
  A suspended company takes nobody (`COMPANY_SUSPENDED`), and an active member is `ALREADY_MEMBER`.
- `PUT /api/ob/system/people/:id/companies/:companyId` with `{ "role_id": 1 }` changes their role. It counts from their next
  request.
- `PUT /api/ob/system/people/:id/companies/:companyId/remove` with `{ "confirm": "their email" }` ends their access to that
  company and deletes their API keys for it. The login is kept, also when it is in no company any more. A login in no company
  cannot sign in, so it cannot accept a new invitation from a company: add the person to the company yourself, with the
  `POST` above.

A login that you deactivated can be removed from a company, but not added to one or given another role (`PERSON_INACTIVE`).
The owner of a company stays its Admin and cannot be removed, the last Admin who can sign in cannot be removed or given
another role, and you cannot remove yourself or change your own role. Somebody whom credit notes or vendor credits refer to
by user is not removed either (`USER_HAS_ASSOCIATED_TRANSACTIONS`).

These three change the database of the company as well as the system database:

- `PERSON_CHANGED` (409): somebody else changed the person or the company at the same moment. Look again, then repeat the call.
- `REMOVAL_NOT_FINISHED` (503): the access has ended, but the person is still in the company's list of users. Repeat the call.
- `NOT_A_MEMBER` (404): the person is not in that company. It is also the answer to a removal that was finished before.
- When the system database fails, the change in the company is undone. If that fails too, the log says so.

A company cannot open a login that you deactivated. Such a login is also kept when its last company removes the person or is
deleted, so its email cannot be used for a new account.

A company that demotes, deactivates or removes an Admin must keep another one who can sign in. That is checked under the same
lock as your changes, so two changes at once cannot leave a company without one.

## Feedback

`GET /api/ob/system/feedback` lists the messages from the [feedback button](FEEDBACK.md), newest first. `?page=` starts at
1; `?page_size=` is 25 unless you set it, up to 100. The answer has `feedback`, `page`, `page_size`, `total` and
`sending_configured` (`false` while the GitHub settings are not set). A message is the user's own text, so it can hold
business details.

`POST /api/ob/system/feedback/:id/resend` sends a message again when `can_resend` is `true`: its `state` is `failed` or
`unknown`, or it is still `pending` after the automatic tries ended. Send `{ "attempts": 5 }`, with the `attempts` the
list shows. It goes up with every send, so a double click or an old page can't send the message twice.

`unknown` means GitHub may already have the issue. Look for its `reference` in the issues first. If there is none, send
`"checked": true` as well. The answer has `id`, `state` and `queued`. When `queued` is `false`, the message goes out with
the next sweep, within about 20 minutes.

Refusals: `FEEDBACK_NOT_CONFIGURED`, `FEEDBACK_NOT_FOUND`, `ALREADY_SENT`, `IN_PROGRESS`, `FEEDBACK_CHANGED` (load the
list again), `CHECK_REQUIRED`.

## Mail

`GET /api/ob/system/mail` shows `configured`, `host`, `port`, `secure`, `from_domain` and the last 50 `failures`. It never
shows the user name or password, nor the full From address, which is often the user name too.

Each failure has `failed_at`, `error_code`, `smtp_status` (the number the mail server gave, if any) and
`recipient_domain`. They are in `ob_mail_failures` in the system database, which keeps the newest 200. An email that is
tried three times can have three rows. The address, subject, text and the mail server's own words are not stored. In a
burst of failures some are left out. Recording never changes whether an email is sent or tried again.

`POST /api/ob/system/mail/test` sends a short message to your own address; there is no way to choose another. You can send
three per fixed 10-minute window. The count starts again at each clock boundary, not 10 minutes after your first test,
so you may be refused soon after a window opens, and allowed right after it ends. It answers `{ "sent": true }`, or one of these codes:

| Code                     | Meaning                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| `MAIL_NOT_CONFIGURED`    | `MAIL_HOST` is empty.                                                                             |
| `TOO_MANY_TESTS`         | Wait for the next 10-minute window (up to 10 minutes).                                            |
| `LIMIT_UNAVAILABLE`      | Redis can't be reached, so the limit can't be checked.                                            |
| `MAIL_LOGIN_FAILED`      | The mail server refused the user name or password.                                                |
| `MAIL_CONNECTION_FAILED` | The mail server can't be reached. Check the host and port.                                        |
| `MAIL_TIMED_OUT`         | No answer within 20 seconds. The message may still arrive.                                        |
| `MAIL_TLS_FAILED`        | No secure connection (also `MAIL_SECURE=true` on a plain port). Check `MAIL_SECURE` and the port. |
| `MAIL_ADDRESS_REFUSED`   | The mail server refused the sender or the recipient.                                              |
| `MAIL_MESSAGE_REFUSED`   | The mail server refused the message.                                                              |
| `MAIL_FAILED`            | Another cause.                                                                                    |

The last seven are also the values of `error_code`. A test that fails has two rows in the audit: the request, and the
failure with its code.

## Finding your user id

The id is the number of your row in the `users` table of the system database. Sign in as the user, then ask the
database, for example `SELECT id, email FROM users WHERE email = 'you@example.com';` in the system database
(`bigcapital_system` by default). Both the id and the email must match what you set, so a changed email locks the entry
out until you update the setting.

## Requirements for the admin user

- A verified, active account.
- Two-factor sign-in turned on. A user without it is refused.
- A session from after two-factor sign-in was turned on. Sign out and in again once after you turn it on.
- A normal signed-in session. API keys are not accepted.

## When you get a 404

Every refusal looks the same: a plain 404 with no explanation, whether the setting is off, the host or address is not
allowed, or the user is not listed. This is deliberate, so the API does not reveal that it exists.

To find the cause, check from the operator side:

1. The server log at start-up. If the settings are partly set, it names which are empty or malformed.
2. That all three required settings are set and that the server was restarted after the change.
3. That you call the admin host name, and that your public address is in the allowed list.
4. That the user id and email match your account, and that two-factor sign-in is on. If you just turned it on, sign
   out and in again.
5. The audit table (below): refused attempts by signed-in users are recorded with a reason.

## Cloudflare

Put the admin host name behind your Cloudflare Tunnel (see [DEPLOY_TUNNEL.md](DEPLOY_TUNNEL.md)) as its own hostname,
with its own Access application. In the Access policy, require both your email address (an Include rule) and your own
IP address (a Require rule). Set `SYSTEM_ADMIN_ALLOWED_IPS` to the same address, so the server checks it too. Keep the
allowed list as short as you can.

The server must see the real client address:

- `TRUST_PROXY` must match the number of proxies in front of the server. `TRUST_PROXY=2` is only for the tunnel setup
  in `DEPLOY_TUNNEL.md`; do not copy it to another setup.
- Before you fill in the allowed list, do the phone test in
  [DEPLOY_TUNNEL.md, step 8](DEPLOY_TUNNEL.md#8-check-the-client-address-once).
- If the audit table shows a `172.x` address, or any other address of a proxy or of Docker, **never add it to the
  allowed list**. It stands for every visitor, not for you. Correct the proxy setup first, then repeat the phone test.

## When your home address changes

If your allowed address is a home connection, it will change from time to time. Over SSH to the server:

1. Edit `.env` and replace the address in `SYSTEM_ADMIN_ALLOWED_IPS`.
2. Recreate the server container so it reads the change. In the tunnel setup, run this in the `/srv/evenbooks` folder;
   `.env` there already names the compose files, so do not add `-f`:

   ```bash
   docker compose up -d server
   ```

   In another setup, use the same compose files you started the stack with.

3. Update the same address in the Cloudflare Access policy.

Until you do, you get a 404.

## What the audit records

Table `ob_system_audit` in the system database, one row per use or refusal:

- the user id, email and the address the request came from,
- whether it was allowed or refused, and the time,
- for an allowed call, what was done (such as `companies.list` or `company_creation.set`),
- for a change, what it was set to and the reason given. The change and its row are saved together or not at all. A
  change that is refused or fails is recorded too, with a code for the cause,
- for a refusal by a signed-in user, the reason. The same refusal from the same address is recorded once an hour at
  most, and the number of refusals recorded per hour is limited. Users who are not listed share one limit; each listed
  admin has their own.

A call that cannot be recorded is not answered. The table holds no company data.

## Program name

The admin page has a "Program name" section. `PUT /api/ob/system/app-name` with `{ "name": "Acme Books", "reason": "..." }`
changes the name users see (default `Evenbooks`); `{ "name": null, "reason": "..." }` goes back to the default. The name
is stored in `ob_system_settings` (`app_name`) and every change is audited (`app_name.set`).

- 1 to 40 characters once trimmed; no control or line-break characters, no `<` or `>`. Otherwise the change is refused
  and recorded (`NAME_INVALID`).
- Shown in the app (sidebar, document title, help, import, tie-out, banking, settings), on sign-in pages (via
  `GET /api/auth/meta`, field `appName`), in email subjects and bodies (escaped), the authenticator app issuer, the passkey
  display name and the recovery-code file.
- If it cannot be read, the default is used; sign-in never fails because of it.
- Never changed by it: the passkey relying-party ID, token issuer/audience, package, environment and database names, and the
  source/license link.
- Set it before people turn on two-step sign-in: authenticator apps keep the name they were set up with.
