# M8 Security review and MFA

Workstream: ROADMAP Milestone 8, item "Security review, MFA" (PLAN.md Phase 7: "Security review, MFA everywhere").
Status: decided 2026-12-14 (Q1-Q8 below). M8a (engine) is implemented; M8b (web) and M8c (review) follow.

## Headline: the engine already has MFA

The upstream engine shipped two-factor sign-in before the fork (`git log` on `modules/Auth/two-factor`: `480e22b56
feat(server): add TOTP two-factor authentication`, then WebAuthn/passkeys, Google re-auth, inactive-account fixes). It
covers almost everything this milestone asked for: TOTP with encrypted secrets, hashed one-time recovery codes, a
pending sign-in challenge, per-challenge and per-user lockout, an org "require for everyone" switch, a guard that
enforces it on every signed-in request, and full classic-UI screens. So M8 is **not** "build MFA". It is:

1. Close the gaps found below (admin reset, session revocation, the Google callback, audit events).
2. Bring the flow to `packages/web`, which today refuses any MFA account at sign-in
   (`packages/web/src/lib/auth/signin.ts`: "two-step verification ... not support yet").
3. Run the security review in this note's plan and fix what it finds.

## 1. Current auth, as built (checked 2026-12-14)

All paths are under `packages/server/src/modules/` unless noted.

| Area                  | How it works                                                                                                                                                                                                                                                                       | Where                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Password sign-in      | `POST /api/auth/signin` runs `LocalAuthGuard` (`Auth/strategies/Local.strategy.ts`) -> `AuthSigninService.signin` (bcrypt check, inactive-account block) -> `resolveSigninTenant` -> **`TwoFactorSigninService.begin`** -> if no challenge, `issueSigninResponse`                  | `Auth/Auth.controller.ts:93`, `Auth/commands/AuthSignin.service.ts`                                          |
| JWT                   | HS256 via `@nestjs/jwt`, secret `APP_JWT_SECRET`, `iss`/`aud` checked, 1 day (30 days with `remember_me`). `verifyPayload` reloads the user and blocks inactive users. **No revocation:** no token version, no `iat` check against password/MFA changes                            | `Auth/Auth.module.ts:107`, `AuthSignin.service.ts:43-90`, `Auth/strategies/Jwt.strategy.ts`                  |
| Global guards         | `ThrottlerGuard` (App), then `MixedAuthGuard` (JWT or API key), `EnsureUserVerifiedGuard`, `TwoFactorEnforcementGuard` (Auth, in that order); `TenancyGlobalGuard` checks the `organization-id` header against `users_tenants` membership                                          | `App/App.module.ts:335`, `Auth/Auth.module.ts:172-184`, `Tenancy/TenancyGlobal.guard.ts`                     |
| Password reset        | `POST /auth/send_reset_password` stores a token (`password_resets`), `POST /auth/reset_password/:token` sets the password. It does not skip MFA (the next sign-in still challenges) but does **not** end existing sessions                                                         | `Auth/commands/AuthSendResetPassword.service.ts`, `AuthResetPassword.service.ts`                             |
| Invites               | `UsersInvite.controller.ts` (signed-in, sends), `UsersInvitePublic.controller.ts` `POST accept/:token` (sets name/password). An invitee meets MFA at their first sign-in (setup challenge if the org requires it)                                                                  | `UsersModule/`                                                                                               |
| Google sign-in        | Optional (only when `GOOGLE_CLIENT_ID`/`SECRET` set). `GET /auth/google/callback` issued the session from `issueSigninResponse` and passed it in the redirect query string. M8a routes it through `TwoFactorSigninService.begin` and moves the token to the URL fragment (item R1) | `Auth/Auth.controller.ts:397-479`                                                                            |
| Roles and permissions | Tenant roles with CASL abilities. Controllers use `@UseGuards(AuthorizationGuard, PermissionGuard)` + `@RequirePermission(action, subject)`. **`PermissionGuard` allows the request when a route has no `@RequirePermission`** (`Roles/Permission.guard.ts:28`)                    | `Roles/`                                                                                                     |
| Tenant isolation      | System DB holds `users`, `tenants`, `users_tenants`, `tenants_metadata`; one MySQL DB per tenant, picked from CLS `organizationId`. `@TenantAgnosticRoute()` skips the header check (auth account, workspaces, two-factor, boot)                                                   | `Tenancy/`, `docs/evenbooks/API_INVENTORY.md:39`                                                             |
| API keys              | `Authorization: Bearer <key>`; SHA-256 stored, revocable, optional expiry; the key carries its `tenantId`, so `TenancyGlobalGuard` skips the header check. **API keys are exempt from MFA** by design, and `RejectApiKeyGuard` stops them changing MFA settings                    | `Auth/api-key/`, `Auth/commands/AuthApiKeyAuthorization.service.ts`, `Auth/two-factor/RejectApiKey.guard.ts` |
| Audit log             | Tenant-DB `audit_logs` (`AuditLog.service.ts record({action, subject, subjectId, trx})`), today used for financial events and views. **No auth or MFA events**                                                                                                                     | `AuditLogs/`                                                                                                 |
| Throttling            | Named throttlers: `default` 300/min, `auth` 30/min on `@AuthThrottle()` routes (all of `Auth.controller.ts`). In-memory storage, so per process                                                                                                                                    | `App/AppThrottle.throttlers.ts`, `common/config/throttle.ts`                                                 |

### MFA already in the engine

| Piece                  | As built                                                                                                                                                                                                                                                                                                                                                                                                      | Where                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Data model (system DB) | `users_two_factor` (user_id PK, `secret`, `pending_secret`, `enabled_at`, `last_used_step` for replay protection), `users_two_factor_recovery_codes` (`code_hash` SHA-256, `used_at`), `auth_two_factor_challenges` (`token_hash`, `purpose` verify/setup, `attempts`, `expires_at`, `consumed_at`, methods), `users_webauthn_credentials`, `auth_webauthn_challenges`, `tenants_metadata.require_two_factor` | `database/system/migrations/20261031000001_create_two_factor_tables.js`, `20261112000001_*`, `20261128000001_*` |
| Secret encryption      | AES-256-GCM, value `v1:<key id>:<iv>:<tag>:<ct>`; key via HKDF from `TWO_FACTOR_ENCRYPTION_KEY` (id `k`), falling back to `APP_JWT_SECRET` (id `j`). Key id is stored so a later dedicated key still reads old rows                                                                                                                                                                                           | `Auth/two-factor/TwoFactorCrypto.service.ts`, `common/config/two-factor.ts`, `.env.example:12-24`               |
| TOTP                   | In-house RFC 6238 (SHA-1, 6 digits, 30 s, +/-1 step, 160-bit secret), timing-safe compare, unit tests                                                                                                                                                                                                                                                                                                         | `Auth/two-factor/totp.ts`, `totp.spec.ts`                                                                       |
| Recovery codes         | 10 codes, 80-bit Crockford base32 `xxxx-xxxx-xxxx-xxxx`, SHA-256 stored, single use                                                                                                                                                                                                                                                                                                                           | `Auth/two-factor/recovery-codes.ts`                                                                             |
| Method registry        | TOTP, WebAuthn, recovery code behind `MfaMethodRegistry`                                                                                                                                                                                                                                                                                                                                                      | `Auth/two-factor/methods/`                                                                                      |
| Sign-in challenge      | Opaque token (hashed), 5 min verify / 10 min setup TTL, 5 tries per challenge, 10 failed codes per user per 15 min -> 429                                                                                                                                                                                                                                                                                     | `TwoFactor.constants.ts`, `TwoFactorChallenge.service.ts`, `TwoFactorSignin.service.ts`                         |
| Self-service           | `GET/POST /auth/two-factor[/setup, /setup/confirm, /recovery-codes, /disable]`; regenerate and disable need password **and** a code                                                                                                                                                                                                                                                                           | `TwoFactor.controller.ts`, `TwoFactor.service.ts`                                                               |
| Org setting            | `GET/PUT /api/organization/two-factor`, `manage all` permission; admin must have MFA first (`TWO_FACTOR_ENABLE_OWN_FIRST`); value cached 30 s                                                                                                                                                                                                                                                                 | `OrganizationTwoFactor.controller.ts`, `TwoFactorPolicy.service.ts`                                             |
| Enforcement            | `TwoFactorEnforcementGuard`: if the org requires MFA and the JWT user has no enrolled method, every route except `@PublicRoute`/`@AllowWithoutTwoFactor` returns `TWO_FACTOR_SETUP_REQUIRED`. HTTP only                                                                                                                                                                                                       | `TwoFactorEnforcement.guard.ts`                                                                                 |
| Errors                 | `{status_code, error, message, code, errors:[{type: code, message}]}`, codes in `TWO_FACTOR_ERRORS`                                                                                                                                                                                                                                                                                                           | `TwoFactor.exceptions.ts`, `TwoFactor.constants.ts`                                                             |
| Classic UI             | Sign-in steps (TOTP verify, setup, recovery code, passkey), `/preferences/security`, org toggle in General preferences                                                                                                                                                                                                                                                                                        | `packages/webapp/src/containers/Authentication/login/`, `Preferences/General/OrganizationTwoFactorSetting.tsx`  |
| Tests                  | `packages/server/test/two-factor.e2e-spec.ts`, unit specs beside each service                                                                                                                                                                                                                                                                                                                                 |                                                                                                                 |

### Hook points for a second factor

- Password: `Auth.controller.ts` `signin()` -> `twoFactorSignin.begin()` (already wired).
- Google: `Auth.controller.ts` `googleCallback()` before `issueSigninResponse` (wired in M8a, R1).
- Every request: `TwoFactorEnforcementGuard` (setup-required case) and `AuthSigninService.verifyPayload` (the place to add
  session revocation).
- Sockets: `Auth/commands/AuthSocketAuthorization.service.ts` (the enforcement guard skips non-HTTP contexts).

## 2. MFA design (gaps on top of what exists)

Scope stays TOTP + recovery codes for the new web app. WebAuthn/passkeys already work server-side and in classic; the
new web app shows them read-only in M8b and adds passkey sign-in later (open question Q3).

### 2.1 Data model

Keep the upstream tables (system DB: MFA belongs to the person, who may belong to several companies). Add one Evenbooks
system migration, `database/system/migrations/20261220000001_ob_auth_security.js`:

- `users.tokens_valid_after DATETIME(3) NULL` (system DB). `verifyPayload` rejects a JWT issued earlier. New tokens
  carry `iat_ms` (issue time in milliseconds) and are compared exactly; older tokens without it fall back to `iat` at
  whole seconds. A fresh token handed back after a change is minted after the bump, so it stays valid. Bumped on:
  MFA disabled (including removing the last passkey), MFA reset by an admin, password reset, password change, recovery codes regenerated (optional), and
  "sign out everywhere". Upstream edit (one line in `verifyPayload` + the bump calls); noted in the commit message.
- `ob_auth_events` (system DB): `id`, `user_id`, `actor_user_id` (null for self), `tenant_id` (null when the event is
  not tied to one company), `event` (string), `ip`, `user_agent` (truncated 255), `created_at`. Index
  `(tenant_id, created_at)`, `(user_id, created_at)`. Auth events live here, not in tenant `audit_logs`, because the
  subject is the system user and several events (sign-in failures, self-service MFA changes on tenant-agnostic routes)
  have no tenant. `detail` is TEXT; string values are shortened before serialising, so it is always valid JSON.
- **Tenant rule:** company admins see only events tagged with their company (`tenant_id` = current tenant); untagged
  events are never listed to admins. The tenant is recorded at write time: a sign-in carries its company; the admin
  reset carries the admin's company; events about the person (failed code, lockout, recovery code used, two-step on/off,
  password reset, sign out everywhere) take the company the person signs in to (default, then legacy, then first active
  membership). A failed password sign-in stays untagged. The members list's last sign-in counts only sign-ins to the
  current company. `mfa_locked_out` is written once per lockout window.

Secrets: unchanged (AES-256-GCM). M8a makes `TWO_FACTOR_ENCRYPTION_KEY` **required in production** (boot warning in
dev, refuse to start with `NODE_ENV=production` and MFA rows present but no key, configurable), documents generating it
(`openssl rand -base64 32`) in `INSTALL.md`, and adds it to `backup.py` docs: losing the key locks every MFA user out.
The key lives in `.env` / the secret store, never in git. A re-encrypt command (`k`-key rotation and `j` -> `k`
migration) is a small CLI in `modules/ob/Security/commands/`.

Recovery codes: unchanged (SHA-256 of 80-bit random codes is sound; slow hashing adds nothing at that entropy).

### 2.2 Enrolment (existing API, new web screens)

1. `POST /api/auth/two-factor/setup` -> `{secret, otpauth_url}` stored as `pending_secret` (30 min).
2. Web shows a QR code of `otpauth_url` (render with `qrcode.react`, already in `pnpm-lock.yaml` for the classic app, so
   adding it to `@evenbooks/web` adds no new package) plus the secret in groups of four for manual entry.
3. User types the 6-digit code -> `POST /setup/confirm {code}` -> `{recovery_codes: [...]}`.
4. Recovery-code screen: copy, download `.txt`, print; a "I saved these" checkbox before Done. Codes are shown once.

Issuer label: `TWO_FACTOR_ISSUER` defaults to `Evenbooks` in config, but `.env.example:22` used to say the upstream name
(rebrand miss; that text appears in people's authenticator apps). Fix via the branding pass.

### 2.3 Sign-in challenge (existing, plus Google)

- `POST /api/auth/signin` returns either the session or `{two_factor_required: true, challenge_token, expires_in,
available_methods}` (or `two_factor_setup_required`). The challenge token is the short-lived pending token: opaque,
  stored hashed, single use, 5 min (setup 10 min), no API access.
- `POST /api/auth/signin/2fa {challenge_token, code | recovery_code}` -> session. Setup-on-sign-in:
  `/auth/signin/2fa/setup` + `/setup/confirm`.
- Rate limits stay as built (5 per challenge, 10 failed per user per 15 min -> 429 `TWO_FACTOR_TOO_MANY_ATTEMPTS`,
  plus the `auth` throttler per IP). M8a adds: a recovery-code sign-in emails the user ("a recovery code was used, N
  left"), and fewer than 3 left shows a banner after sign-in.
- **Google callback (R1):** call `begin()`; when a challenge comes back, redirect to the web app's two-step page with the
  challenge token instead of a JWT. Also move the JWT out of the query string (fragment or one-time code exchange).

### 2.4 Disable, regenerate and reset

- Self disable / regenerate: existing (password + current code). The new web screen also accepts a recovery code in
  place of the TOTP code. After disable, bump `tokens_valid_after` (other sessions end; the current one gets a fresh
  token in the response). Disable is refused with `TWO_FACTOR_REQUIRED_BY_ORGANIZATION` when any of the user's active
  companies requires MFA (today a user can turn it off and is then forced straight back into setup; refusing is clearer).
- **Admin reset (new):** `POST /api/ob/users/:id/two-factor/reset {password}` in `modules/ob/Security`.
  - Actor needs `manage all` in the current company, re-enters their own password (and code if they have MFA), and
    cannot reset themselves (use the self flows).
  - Because MFA is per person across companies, the reset is allowed only when every active company the target belongs
    to has the actor as an administrator; otherwise `TWO_FACTOR_RESET_OTHER_COMPANY` (403). Q1.
  - The target must not outrank the actor in the current company (a non-owner administrator cannot reset the
    owner); otherwise `TWO_FACTOR_RESET_NOT_ALLOWED` (403).
  - Effect: `TwoFactorService.removeAll(userId)` (exists, unused today), WebAuthn credentials removed, recovery codes
    cleared, `tokens_valid_after` bumped, email to the target. If the company requires MFA the target sets it up again at
    next sign-in.

### 2.5 Org setting "require two-step for all users"

Existing `PUT /api/organization/two-factor {required}` with the "enable your own first" rule. M8b adds the toggle to the
web app, with a count of members who have not set it up yet. Turning it on does not end sessions: those users get
`TWO_FACTOR_SETUP_REQUIRED` on their next request and the web app routes them to setup (allowed routes:
`/auth/two-factor/*`, `/auth/account`, sign-out).

### 2.6 Classic app (`packages/webapp`) enforces the same rules

Classic talks to the same API and every check is server-side (`begin()` at sign-in, the global enforcement guard), so
the classic UI follows the same rules. The paths to check are server paths, all covered above or in the review: the Google
callback (R1), API keys (exempt by design: Q2), sockets (enforcement guard skips non-HTTP), and old 30-day JWTs after a
reset (fixed by `tokens_valid_after`). M8c adds an e2e that drives each sign-in entry point with MFA on. No classic UI
work.

### 2.7 API additions and errors (snake_case on the wire)

| Method | Path                                 | Notes                                                                                                                    |
| ------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| POST   | `/api/ob/users/:id/two-factor/reset` | `{password, code?}` -> `{reset: true}`                                                                                   |
| GET    | `/api/ob/users/security`             | Members of this company with `two_factor_enabled`, `methods`, `recovery_codes_remaining` (count only), `last_sign_in_at` |
| GET    | `/api/ob/security/events`            | `?user_id&from&to&page` -> events for members of this company; `manage all`                                              |
| POST   | `/api/ob/auth/sessions/revoke`       | Sign out everywhere (self)                                                                                               |

New codes, same envelope as `TwoFactor.exceptions.ts` (`errors[0].type`): `TWO_FACTOR_RESET_OTHER_COMPANY` (403),
`TWO_FACTOR_RESET_SELF` (400), `TWO_FACTOR_RESET_NOT_ALLOWED` (403), `TWO_FACTOR_REQUIRED_BY_ORGANIZATION` (400), `REAUTH_FAILED` (401), `SESSION_REVOKED`
(401, from `verifyPayload`). Existing codes are reused unchanged.

### 2.8 Web screens (`packages/web`)

Model the experience on how QuickBooks Online users meet two-step sign-in (password, then a separate code screen, a
"use another way" link, a security page under the account menu), in our own words. Never copy QuickBooks text or
artwork (rule 4). Draft wording is ours, e.g. "Enter the 6-digit code from your authenticator app" and "Use a recovery
code instead".

- `/login` -> `/login/verify` (code field with numeric keypad, auto-submit at 6 digits, "Use a recovery code instead",
  "Back to sign in"; expired challenge -> back to `/login` with a message) and `/login/setup` (required setup).
- Account menu (top bar, profile) -> **Sign-in & security** page: two-step status, set up / turn off, new recovery codes,
  sign out everywhere, passkeys listed read-only with "manage in classic" until Q3.
- Gear -> Settings -> **Advanced** -> "Security" row (admins): require two-step for everyone; member list with status
  and "Reset two-step"; link to the security events list.
- Global: any `TWO_FACTOR_SETUP_REQUIRED` response routes to setup; `SESSION_REVOKED` signs out.

### 2.9 Library choice

Keep the in-house `totp.ts` (RFC 6238, ~150 lines, timing-safe, tested). `otplib` is **not** in `pnpm-lock.yaml`;
adding it would replace audited working code for no gain. M8a adds the RFC 6238 Appendix B test vectors to `totp.spec.ts`
(SHA-1 rows) so correctness is pinned. QR rendering in the web app: `qrcode.react` (already locked at 4.2.0).

### 2.10 Audit events (`ob_auth_events`)

`signin_succeeded` (method: password/google/passkey, mfa: bool), `signin_failed` (password stage, no user id if the email
is unknown; store the email hash only), `mfa_challenge_failed`, `mfa_locked_out`, `mfa_enabled`, `mfa_disabled`,
`mfa_reset_by_admin` (actor), `recovery_code_used`, `recovery_codes_regenerated`, `webauthn_added/removed`,
`org_mfa_required_changed` (actor, tenant), `password_reset_requested`, `password_reset_completed`,
`sessions_revoked`, `api_key_created/revoked`. Written from event subscribers (`events.auth.*` already exists for
sign-in) so upstream services barely change; where no event exists, one emit line each (noted in the commit message).
Never store codes, secrets or tokens.

## 3. Security review plan (run in M8c; nothing reviewed yet)

Each item: method, then what counts as a finding. Findings go to `docs/evenbooks/SECURITY_REVIEW.md` with severity
(critical/high/medium/low), file, repro, fix PR.

| #   | Area                         | How it is checked                                                                                                                                                                                                                                                                                                                                         | Finding if                                                                                                                                                    |
| --- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Authentication               | Read every `@PublicRoute`/`@TenantAgnosticRoute`/`@AllowWithoutTwoFactor` (grep list in the report); e2e for each sign-in path with MFA on; JWT alg/claims/expiry; reset-token entropy, expiry, single use; user enumeration on signin/reset/signup                                                                                                       | Any path yields a session without the second factor; a token survives reset/disable; reset token reusable or guessable; responses differ by account existence |
| S2  | Tenant isolation             | Script lists every route under `modules/ob/**` and its guards; for each, an e2e that calls it with org A's JWT and org B's `organization-id`, and with org A's API key plus org B's header; grep `ob/` services for queries that take a `tenant_id`/`organization_id` from the request body or a raw system-DB query                                      | A cross-org request returns 2xx or another company's data; any ob service reads tenant identity from input instead of CLS                                     |
| S3  | Authorization on ob/\*       | Generated table route -> `@RequirePermission` (missing means allow, `Permission.guard.ts:28`); e2e with a least-privilege role per module                                                                                                                                                                                                                 | A write route without a permission, or a read route exposing data the role cannot see in classic                                                              |
| S4  | File uploads/imports         | `ob/Migration` (QuickBooks import), `ob/BankFeed` statement upload (larger body limit, `bodyLimit.ts`), upstream `Import`, attachments: size caps, type sniffing, zip/XML handling, path joins, parser limits                                                                                                                                             | Unbounded size/rows, zip-slip, XXE, path traversal, executable types stored and served inline                                                                 |
| S5  | CSV/formula injection        | Export CSV/XLSX (`modules/Export`, `FinancialStatements/common/TableSheet.ts`, ob reports, tie-out export): create a customer named `=HYPERLINK(...)`, export, open                                                                                                                                                                                       | Any cell starting `= + - @ \t \r` is written unescaped                                                                                                        |
| S6  | SSRF                         | List every outbound HTTP call: Gotenberg/Chromiumly PDF rendering (`libs/chromiumly`, `common/config/gotenberg.ts`) for user-controlled URLs or HTML that can fetch (`<img src=http://169.254.169.254>` in a template, logo URL); webhooks table (`tenant/migrations/20250417120000_create_webhooks_table.ts`) delivery; Plaid/Stripe/bank-feed callbacks | A user-supplied URL or HTML is fetched server-side without an allowlist/private-range block                                                                   |
| S7  | Secrets and env              | `git log -p` secret scan (gitleaks), `.env.example` defaults, startup with empty `APP_JWT_SECRET`/`TWO_FACTOR_ENCRYPTION_KEY`, logs for tokens (Google redirect query string, request logging), Docker images for baked `.env`                                                                                                                            | A real secret in history; the app boots in production with a missing or default secret; tokens in logs/URLs                                                   |
| S8  | Rate limiting                | Throttler storage (in-memory per process), proxy/IP trust (`X-Forwarded-For`), limits on signin, reset, invite, signup, 2FA, public estimate links                                                                                                                                                                                                        | Limits defeated by header spoofing or multiple instances; no limit on an email-sending route                                                                  |
| S9  | Headers and CORS             | `curl -I` the stack (nginx + server); `main.ts` has no `helmet` or CORS setup today                                                                                                                                                                                                                                                                       | Missing HSTS/CSP/`X-Content-Type-Options`/frame-ancestors on the web app; CORS reflecting arbitrary origins with credentials                                  |
| S10 | Dependencies                 | `pnpm audit --prod`, plus `osv-scanner` on the lockfile; check the Docker base images                                                                                                                                                                                                                                                                     | High/critical advisory in a reachable production dependency without a recorded exception                                                                      |
| S11 | Session storage              | `packages/web` keeps the JWT in localStorage (`lib/auth/session.ts` comment); XSS sinks (`dangerouslySetInnerHTML`, PDF/HTML previews)                                                                                                                                                                                                                    | Any XSS sink with user data (token theft is then total)                                                                                                       |
| S12 | Accounting integrity via API | Hard deletes of posted entries reachable by any role; idempotency key scope (`IdempotencyInterceptor`) per tenant                                                                                                                                                                                                                                         | A posted entry can be deleted, or an idempotency key replays across tenants                                                                                   |

### Leads noticed while reading (unverified, check first in M8c)

- **R1:** Google sign-in did not use the second step and passed the session token in the redirect URL. Fixed in M8a.
- **R2:** no JWT revocation; 30-day `remember_me` tokens outlive password reset, MFA disable and admin changes.
- **R3:** `ob/Void/Void.controller.ts` uses `AuthorizationGuard` without `PermissionGuard`; `ob/RecurringTransactions`
  has `PermissionGuard` but no `@RequirePermission` found, which the guard treats as allow.
- **R4:** no `helmet`/CORS config in `main.ts`; no security headers found under `docker/`.
- **R5:** no formula escaping visible in `modules/Export`.
- **R6:** throttler storage is in-memory; per-user MFA lockout is DB-backed (fine), but per-IP limits reset per process.
- **R7:** `.env.example` `TWO_FACTOR_ISSUER` (fixed: it now says Evenbooks); MFA secrets fall back to a key derived from
  `APP_JWT_SECRET`, so rotating the JWT secret silently breaks MFA unless a dedicated key is set.
- **R8:** `TwoFactorEnforcementGuard` returns early for non-HTTP contexts (sockets).

## 4. PR split

Each PR targets `main` from a feature branch, has a note in the commit message per upstream file, and runs the targeted
tests, the e2e suite and the invariants script against a live stack before merge.

### M8a MFA engine gaps (`modules/ob/Security` + small upstream edits)

Contents: system migration (`tokens_valid_after`, `ob_auth_events`), revocation check in `verifyPayload`, admin reset,
member security list, events API and subscribers, Google callback challenge (R1) and token-out-of-URL, disable refused
when required, recovery-code-used email, production key requirement + re-encrypt CLI, RFC 6238 vectors, issuer rename.

Acceptance:

- With MFA enabled, no sign-in path (password, Google, invite accept then sign-in, password reset then sign-in) returns
  an access token without a valid code; tested.
- A JWT issued before disable/reset/password reset gets 401 `SESSION_REVOKED`.
- Admin reset works for a single-company member, is refused for self and for a member of another company the actor does
  not administer, and needs the actor's password.
- Every event in 2.10 is written once, without secrets.

Tests: Jest e2e `packages/server/test/ob-security.e2e-spec.ts` (new) and additions to `two-factor.e2e-spec.ts`
(computes TOTP codes with the exported `totp.ts` helpers); unit specs for the revocation check and the reset rule.

### M8b MFA web (`packages/web`)

Contents: `/login/verify`, `/login/setup`, Sign-in & security page, recovery-code screen, admin Security section, global
handling of `TWO_FACTOR_SETUP_REQUIRED`/`SESSION_REVOKED`, `qrcode.react` dependency.

Acceptance: a user enrols with an authenticator app, signs out, signs in with a code and with a recovery code; an admin
requires MFA and an unenrolled member is routed to setup; an admin resets a member; all copy is our own wording.

Tests: vitest for `signin.ts` (challenge branch), the code field and the setup state machine; Playwright
`packages/web/e2e/mfa.spec.ts` against the live stack, generating TOTP codes in the test from the secret shown on the
setup screen (small `otp` helper in `e2e/session.ts`, Node `crypto`, no new dependency).

### M8c Security review and fixes

Contents: run section 3, write `docs/evenbooks/SECURITY_REVIEW.md`, fix critical/high in this PR or split per area
(likely R3 permissions, R4 headers, R5 formula escaping, S2 isolation e2e). Add a route-guard inventory test that fails
when a new `ob/` controller route has no permission metadata.

Acceptance: every S-item has a result; no open critical/high; medium/low tracked in `KNOWN_ISSUES.md`.

Tests: `packages/server/test/ob-tenant-isolation.e2e-spec.ts` (two orgs, every ob route), `ob-permissions.e2e-spec.ts`,
unit test for the CSV escape helper.

### Invariants script (`scripts/evenbooks/accounting_invariants.py`)

The script signs up a fresh throwaway user and company (`accounting_invariants.py:45-49`), so the requirement is off
and its sign-in keeps working with no change. Add one section, `M8: MFA`, run last so it cannot break earlier checks,
against a second throwaway company:

1. Enable TOTP for the throwaway user (`/auth/two-factor/setup`, compute the code with `hmac`/`base64`/`struct` from the
   stdlib, confirm), turn on "require for all".
2. Check: password-only sign-in returns `two_factor_required` and **no** `access_token`; `/auth/signin/2fa` with a wrong
   code is refused; with the right code a token comes back.
3. Check: a second member (invited, then signed in without MFA) gets `TWO_FACTOR_SETUP_REQUIRED` on a ledger read
   (`GET /accounts`), i.e. the API refuses data without the second factor.
4. Check: after disable is refused (`TWO_FACTOR_REQUIRED_BY_ORGANIZATION`) and the requirement is turned off, disable
   works and the old token gets `SESSION_REVOKED`.

These are access rules, not accounting rules, but they protect the books and the script is the one thing run against
every live stack, so a short section belongs there. If the operator runs the script against a stack where they want no
throwaway MFA data, `EVENBOOKS_SKIP_MFA=1` skips it.

## 5. Upstream files touched (each gets a note in the commit message)

`Auth/commands/AuthSignin.service.ts` (revocation check, bump on reset), `Auth/Auth.controller.ts` (Google callback),
`Auth/two-factor/TwoFactor.service.ts` (bump + event on disable, refuse when required), `Auth/commands/AuthResetPassword.service.ts`
(bump), `.env.example` (issuer, key docs), possibly `main.ts` (headers, M8c) and `Export` (formula escape, M8c).

## 6. Decisions (2026-12-14)

The orchestrator took the default for each question.

- **Q1 Refuse.** An admin cannot reset two-step for a user who also belongs to a company that admin does not run
  (`TWO_FACTOR_RESET_OTHER_COMPANY`, 403). "Runs" means: `manage all` in the current company, and the `owner`
  membership (`user_tenants.role`) in every other active company of the target. The user signs in with a recovery
  code instead, or the operator resets them from the command line.
- **Q2 API keys stay exempt** from "require two-step". Keys are machine credentials; `RejectApiKeyGuard` already stops
  them changing two-step settings.
- **Q3 Passkeys later.** The new web app lists them read-only in M8b.
- **Q4 Challenge after Google.** Google sign-in goes through the same second step as a password sign-in, and the org
  rule means the same thing on every path.
- **Q5 System table** `ob_auth_events`.
- **Q6 No cookie move** in M8; recorded as a review item with a plan.
- **Q7 Refuse to start** with `NODE_ENV=production`, two-step rows present and no `TWO_FACTOR_ENCRYPTION_KEY`.
  `TWO_FACTOR_REQUIRE_ENCRYPTION_KEY=false` turns the check off. `pnpm cli:ob:two-factor:reencrypt` (see
  `INSTALL.md`) moves rows from the `APP_JWT_SECRET` fallback to the dedicated key.
- **Q8 No "remember this device".**

## Outcome

M8 is done. M8a added the MFA engine, M8b the web screens, and M8c a round of hardening across the product: API
keys, route permissions, output escaping, webhooks, response headers and attachments. Each area now has tighter
checks with tests, and the sign-in activity list in Settings names every event it records. Follow-ups are tracked
separately in the issue tracker and in section 7 below.

## 7. Follow-ups (not in M8a)

- Sockets re-check revocation only when they connect; an open socket outlives a revoked session until it reconnects.
- Q1 skips inactive companies of the target when deciding whether an admin may reset.
- Pruning of `ob_auth_events`, and a cap on failed sign-ins recorded for unknown emails.
- Email the member after an admin resets their two-step.
- An e2e test for removing the last passkey (it should end sessions and pending challenges like the other paths).
- A challenge inserted in the same second as a revocation can slip past the `tokens_valid_after` check, because
  challenge times are stored in whole seconds. Closing it needs a millisecond-precision column; accepted risk for now.
- "Sign out everywhere" makes its two writes (sessions, pending challenges) outside one transaction. The `find()`
  check against `tokens_valid_after` still refuses an old challenge if the second write fails.
- A revocation that lands between `consume()` and token signing in `TwoFactorSignin.finish()` survives: re-check
  `tokens_valid_after` after `consume()`.
- `TwoFactorSignin.finish()` does not refuse an inactive user.
- Accepted risk: a password reset takes its revocation time inside the reset transaction, before commit. A sign-in
  with the old password that completes in that millisecond window can keep its token (the same race existed before).
- For support: an admin two-step reset keeps the member's failed-attempt counts, so a member who is already locked
  out stays locked until the lockout window passes.

### M8b follow-ups (web, not in M8b)

- Passkey sign-in and passkey add/remove in the new web app (Q3). M8b lists passkeys read-only and points to the classic
  app; the sign-in code page offers the authenticator code and recovery codes only.
- Two-step for accounts that sign in with Google and have no password: the setup confirm needs a Google re-auth proof
  (`WEBAUTHN_GOOGLE_REAUTH_REQUIRED`); the new web app sends people to the classic app for that case. Google sign-in
  itself is not in the new web app yet, so the Google callback's challenge redirect has no web page to land on.
- Adding a second authenticator method while a passkey is already enrolled needs a passkey step-up
  (`reauth_challenge_token`); not offered in the new web app.
- The web Playwright spec mocks the member list for the admin reset (adding a member needs the emailed invite token,
  which the web e2e cannot read). The real reset is covered by `packages/server/test/ob-security.e2e-spec.ts`. An
  invited member routed to setup is covered by the vitest page tests and the engine e2e, not the web e2e.
- Security events list: page through newest first only; filters by member and date (`user_id`, `from`, `to`) are in the
  API but not in the web screen yet.
- New recovery codes dialog: before the "saved" box is ticked, Escape and the close button do nothing and say nothing;
  disable the close button or show a short hint. Also assert that the dialog does close once the box is ticked.
- A challenge that offers only passkeys (`['webauthn']`) still shows the recovery-code field; show the passkey note
  whenever the app code is not offered and the field only when recovery codes are.
