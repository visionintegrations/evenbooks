# M8 P1 "Get in": sign-up, password reset, invitations, company setup (G2, G3)

Owner: Core. Parent: [m8-web-parity.md](m8-web-parity.md) (G2, G3, slice P1). Status: P1 merged; P1b (sign-in page links) built, see [P1b](#p1b-sign-in-page-links).

Today `packages/web` has only `/login`. A new person cannot create an account, a user who forgot a password
cannot recover it, an invited user cannot join, and a fresh account cannot get past sign-in, because the engine
answers **401** on every tenant route until the company is built (`EnsureTenantIsInitialized` guard) and the web
client signs out on any 401. P1 adds the pages and a small "account gate" so every path ends on Home.

**Constraint (M8b).** Team Banking owns the sign-in page and its submit path (`features/auth/LoginPage.tsx`,
`lib/auth/signin.ts`, branch `ws/m8b-mfa-web`). P1 does not edit either. P1 may **call** `signin()` unchanged
(after sign-up and invitation accept). Links from the sign-in page ship in follow-up P1b (below), after M8b.
_Superseded by P1b:_ M8b has merged, and P1b adds the two links to `LoginPage.tsx` (submit path untouched).

## Screens, routes and field order

All pages are public (no shell), centred card, Evenbooks logo, our own wording. Paths under `/auth/` match the
links the engine already mails (`AuthMailMessages`, `SendInviteUsersMailMessage`), so no engine change is needed.

| Route                                                  | Screen                | Fields / content, in order                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------ | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/signup`                                              | Create your account   | First name, Last name, Email, Password (show/hide, "at least 10 characters"), button **Create account**; line "Already have an account? Sign in". If `GET /api/auth/meta` says `signup_disabled`, show "New accounts are turned off on this server. Ask your administrator for an invitation." and no form.                                                                                           |
| `/auth/send_reset_password` (alias `/forgot-password`) | Reset your password   | Email, button **Send reset link**. Always ends on "If an account uses that email, we sent a link. It works for 1 hour." (the engine does not reveal whether the email exists). Link back to sign in.                                                                                                                                                                                                  |
| `/auth/reset_password/$token`                          | Choose a new password | New password, Confirm password, button **Save password**. Success: "Password saved" then **Sign in** button to `/login`. Expired/invalid token: message plus link to request a new one.                                                                                                                                                                                                               |
| `/auth/invite/$token/accept`                           | Join _{company name}_ | Loads `check` first. Shows "You were invited to join {org_name} as {email}" (email read-only), then First name, Last name, Password, button **Join company**. Invalid or expired (24 h): "This invitation is no longer valid. Ask the person who invited you to send a new one."                                                                                                                      |
| `/auth/email_confirmation?token&email`                 | Confirm your email    | Auto-posts on load; spinner, then "Email confirmed" with **Continue** (to `/dashboard`, gate decides) or the error.                                                                                                                                                                                                                                                                                   |
| `/verify-email`                                        | Check your inbox      | Signed in but unverified. "We sent a link to {email}." Buttons **Resend email**, **Sign out**.                                                                                                                                                                                                                                                                                                        |
| `/setup`                                               | Set up your company   | Signed in, company not built. Business name, Industry (optional, free list), Country, Home currency (defaults from country, warning "You can't change this after you add transactions"), First month of fiscal year (default January), Time zone (default browser zone). Language is sent as `en`, date format left to the engine default; both stay editable in Settings. Button **Set up company**. |
| `/setup` (building state)                              | Setting up _{name}_   | Progress steps ("Creating your books", "Adding a starter chart of accounts", "Almost done"), driven by the job; on success "Your company is ready" auto-continues to `/dashboard` after 2 s. On failure: "Setup didn't finish", **Try again** returns to the form with the values kept.                                                                                                               |

QuickBooks-familiar flow: account first, then a short company interview, then Home. We keep the interview to
one page (the fields the engine needs) rather than a multi-step questionnaire; extra questions are out of scope.

### Account gate (how a user lands in the app)

`appLayout` and `formLayout` already run `requireSession`. P1 adds `requireReadyAccount` after it, for `mode: 'api'`
sessions only (demo skips it). It runs once per session and caches the result in memory:

1. `GET /api/auth/account` (tenant-agnostic, ignores verified). If `verified === false` redirect `/verify-email`.
2. `GET /api/organization/current` (ignores initialized and verified). If `is_ready` go on. If not ready,
   redirect `/setup` (the setup page shows the building state if `is_build_running` / a stored job id).

So every entry point (sign-in redirect to `/dashboard`, sign-up, invite accept, a bookmark) lands on Home once the
account is verified and the company is built, without touching the sign-in page. `/setup` and `/verify-email`
require a session and redirect to `/dashboard` when the gate already passes. The 401 sign-out in `client.ts`
stays as it is: the gate stops tenant calls before they can 401.

## Engine endpoints (wire is snake_case; requests are sent camelCase, as elsewhere in packages/web)

Service errors: `{ errors: [{ type, message }] }`, parsed by `parseApiError` into `ApiError.codes`. DTO errors:
400 `{ message: [...] }`. All `/api/auth/*` routes are throttled (default 30/min; CI 300/min): 429 shows "Too many
attempts. Wait a minute and try again."

| Call                                                 | Request                                                                                                                                                     | Success                                                                    | Errors to map                                                                                                                                                                                                                           |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/auth/meta` (public)                        | none                                                                                                                                                        | `{ signup_disabled, google_enabled }`                                      | none                                                                                                                                                                                                                                    |
| `POST /api/auth/signup` (public)                     | `{ firstName, lastName, email, password }` (password 10-128)                                                                                                | 201 `{ user_id, tenant_id, organization_id }`, **no token**                | `EMAIL_EXISTS` (email field: "An account already uses this email. Sign in or reset your password."), `SIGNUP_RESTRICTED`, `SIGNUP_RESTRICTED_NOT_ALLOWED` ("This server doesn't accept sign-ups from that email."), 400 password length |
| then `signin(email, password)` (existing, unchanged) |                                                                                                                                                             | session                                                                    | any `SigninError`: send to `/login` with the email                                                                                                                                                                                      |
| `POST /api/auth/signup/verify` (public)              | `{ email, token }`                                                                                                                                          | 200 user                                                                   | `SIGNUP_CONFIRM_TOKEN_INVALID`                                                                                                                                                                                                          |
| `POST /api/auth/signup/verify/resend` (signed in)    | none                                                                                                                                                        | `{ code: 200, message }`                                                   | `USER_ALREADY_VERIFIED` -> continue to `/dashboard`                                                                                                                                                                                     |
| `GET /api/auth/account` (signed in)                  | none                                                                                                                                                        | `{ id, first_name, last_name, email, verified, tenant_id, ... }`           | 401 -> session gone                                                                                                                                                                                                                     |
| `POST /api/auth/send_reset_password` (public)        | `{ email }`                                                                                                                                                 | 200, empty, also for unknown emails                                        | 400 empty email                                                                                                                                                                                                                         |
| `POST /api/auth/reset_password/:token` (public)      | `{ password }`                                                                                                                                              | 200                                                                        | `TOKEN_INVALID`, `TOKEN_EXPIRED` (default 3600 s, `RESET_PASSWORD_SECONDS`), `USER_NOT_FOUND`, 400 length                                                                                                                               |
| `GET /api/invite/check/:token` (public)              | none                                                                                                                                                        | `{ invite_token: { email, token, created_at }, org_name }`                 | `INVITE_TOKEN_INVALID` (also expired: 24 h)                                                                                                                                                                                             |
| `POST /api/invite/accept/:token` (public)            | `{ firstName, lastName, password }`                                                                                                                         | `{ message }`, no token                                                    | `INVITE_TOKEN_INVALID`, 400 length; then `signin(check.email, password)`                                                                                                                                                                |
| `GET /api/organization/current` (signed in)          | none                                                                                                                                                        | tenant + `metadata`, with `is_ready`, `is_build_running`, `build_job_id`   | 401 `TENANT.NOT.FOUND`                                                                                                                                                                                                                  |
| `POST /api/organization/build` (signed in)           | `{ name, industry?, location (ISO 3166 alpha-2), baseCurrency (ISO 4217), timezone (IANA), fiscalYear ('january'..'december', lowercase), language: 'en' }` | 200 `{ type, code, message, data: { job_id, delay, processed_on } }`       | `TENANT_ALREADY_BUILT` (go to `/dashboard`), `TENANT_IS_BUILDING` (show building state), 400 field errors                                                                                                                               |
| `GET /api/organization/build/:jobId` (signed in)     | none                                                                                                                                                        | `{ id, state, progress, is_completed, is_running, is_waiting, is_failed }` | 404 `JOB_NOT_FOUND` -> fall back to `organization/current`                                                                                                                                                                              |

Polling: every 1.5 s, up to 5 minutes, tolerating 5xx (the shared stack restarts) like `e2e/session.ts`. Stop on
`is_completed` (then confirm `is_ready` via `organization/current`, drop the gate cache) or `is_failed`. The job id
is kept in `sessionStorage` because `build_job_id` is only set once the worker starts; on reload with no stored id,
`is_build_running` decides between building state and form.

Public calls use `publicRequest()` (no auth header, a 401 never signs out). Signed-in calls use `request()`.

## Data / http layer additions

- `src/data/engine/onboarding.ts`: `authMeta`, `signup`, `confirmEmail`, `resendConfirmation`, `getAccount`,
  `sendResetLink`, `resetPassword`, `checkInvite`, `acceptInvite`, `currentOrganization`, `buildOrganization`,
  `buildJobStatus`. Each normalises the camelized response into a small typed result in `data/types.ts`.
- These are engine-only (no demo equivalent), so they are **not** added to `DataSource`/`ds()`. `mocks/api.ts`
  gets `mockOnboarding` fixtures (meta, account, organization not-ready/ready, job states, invite check) used by
  component tests through `stubEngine`.
- `src/lib/api/errors.ts` `KNOWN`: add `EMAIL_EXISTS`, `SIGNUP_RESTRICTED*`, `SIGNUP_CONFIRM_TOKEN_INVALID`,
  `TOKEN_INVALID`, `TOKEN_EXPIRED`, `INVITE_TOKEN_INVALID`, `TENANT_ALREADY_BUILT`, `TENANT_IS_BUILDING` with our text.
- `src/lib/auth/account-gate.ts`: `requireReadyAccount`, the per-session cache, `resetAccountGate()` (called on
  sign-out via `subscribeSession`).
- `src/features/onboarding/`: `SignupPage`, `ForgotPasswordPage`, `ResetPasswordPage`, `AcceptInvitePage`,
  `ConfirmEmailPage`, `VerifyEmailPage`, `SetupCompanyPage` (+ `setup-logic.ts`: country -> currency/time zone
  defaults, zod schemas shared with tests). Routes are lazy, registered in `router.tsx` next to the public routes.
- The confirmation link is mailed with the email **not URL-encoded**; read `email` from the raw query string
  with `decodeURIComponent` so `+` in an address survives (URLSearchParams turns it into a space).

## Tests

Vitest (`src/features/onboarding/*.test.ts(x)`, `src/data/engine/onboarding.test.ts`, `account-gate.test.ts`):

1. Each engine call sends the right method/path/body and reads the snake_case response (stubEngine).
2. Error mapping: every code above lands on the right field or banner, 429 text, unknown code falls back.
3. Schemas: password 10-128, confirm must match, email format, required setup fields; country default currency.
4. Gate: unverified -> `/verify-email`; not ready -> `/setup`; ready -> passes; demo skips; cached once per session,
   cleared on sign-out.
5. Setup polling: waiting -> running -> completed lands on `/dashboard`; failed shows retry with values kept;
   5xx tolerated; 404 job falls back to `organization/current`; `TENANT_IS_BUILDING` resumes polling.
6. Sign-up with signup disabled hides the form; `EMAIL_EXISTS` shows the sign-in/reset hints.
7. Confirm-email page decodes `a+b@example.test` from a raw link; invalid token message; resend.

Playwright (`packages/web/e2e/get-in.spec.ts`, live engine):

- **Sign up -> setup -> Home**: fill `/signup`, then `/setup` form, wait through the building state, assert Home.
- **Forgot/reset password**: make a user via API, request a link on `/forgot-password`, read the link from Mailpit,
  open the same path on the web origin, set a new password, then sign in through the API with it (not the page).
- **Accept invitation**: `newCompany()` as owner, `PATCH /api/invite { email, roleId }` (role from `GET /api/roles`),
  read the link from Mailpit, accept on `/auth/invite/$token/accept`, assert Home shows the owner's company name.
- **Signed-in user with no company** goes to `/setup` when opening `/dashboard` (API sign-up + sign-in).

Getting tokens: the engine never returns reset or invite tokens in a response, only by mail (Bull queue ->
SMTP). `web-e2e.yml` already sets `MAIL_HOST=localhost MAIL_PORT=1025` but runs no SMTP server, so P1 adds a
Mailpit service container (`axllent/mailpit`, ports 1025 and 8025) and `e2e/mailbox.ts` (poll
`GET /api/v1/search?query=to:"<addr>"`, read the message text, regex the `/auth/...` link, take its path). Locally
the specs read `MAILPIT_URL` (Ops range: UI 5225, SMTP 5226) and `test.skip` with a reason when it is unset.
Email confirmation stays **unit-test-only** in CI: `SIGNUP_EMAIL_CONFIRMATION=false` there, and turning it on would
break every other spec's `newCompany()`. A local-only spec (`E2E_SIGNUP_CONFIRMATION=1` against a stack with
confirmation on) covers sign up -> `/verify-email` -> mailed link -> Home.

## Acceptance criteria

1. A new person signs up at `/signup`, lands on `/setup`, sets up a company and lands on Home (e2e).
2. When the server requires confirmation, an unverified user sees `/verify-email`, can resend, and the mailed
   link confirms and continues to setup/Home (unit + local e2e).
3. A user requests a reset link, opens the mailed link, saves a new password and can sign in with it; the old
   password no longer works (e2e). Expired and used links show the request-again message (unit).
4. An invited user opens the mailed link, sees the inviting company's name, accepts, and lands on Home of that
   company (e2e). Invalid or expired links show our message (unit).
5. A signed-in user whose company is not built is never signed out by a 401; any app route redirects to `/setup`,
   and a reload during the build resumes the building state (e2e + unit).
6. Signup disabled on the server hides the sign-up form; error codes in the table show our wording (unit).
7. `LoginPage.tsx` and `lib/auth/signin.ts` are unchanged in the P1 diff; demo mode is unaffected. (P1b later
   edits `LoginPage.tsx` for the links only.)
8. `pnpm --filter @evenbooks/web test`, `typecheck`, `lint`, the new e2e spec and the full web e2e suite pass
   against a live stack; the invariant script passes (no engine change expected). No QuickBooks text or branding.
   The e2e criterion covers the P1 flows (sign-up, reset, invite, gate) through their pages; the P1b sign-in
   links are covered by unit tests only (see P1b).

## Follow-up P1b (after M8b merges, coordinated with Banking)

A few lines on the sign-in page: "Forgot password?" under the password field (to `/forgot-password`) and
"Create an account" under the button (to `/signup`, hidden when `signup_disabled`), and, on `/signup` and invite
accept, routing a two-step challenge from `signin()` into M8b's code step instead of `/login`. Banking reviews.

## Out of scope

- Any change to the sign-in page, its submit path or two-step sign-in (M8b, G6). Links: P1b above (since added;
  the submit path and two-step sign-in stay out of scope).
- Sign in with Google on the new pages (engine supports it; later, with P1b).
- Engine changes (none needed: the 401-before-setup and the unencoded confirmation link are handled in the web app).
- Multi-company switching, creating a second company (EE Workspaces), subscriptions/billing.
- Users and roles management and sending invitations from the web app (P5, G9), profile and password change (G23).
- Extra QuickBooks-style interview questions (business type, what you sell, how you get paid) and a "first
  steps" checklist on Home; date format and language pickers (Settings already has them).
- Moving the token to an httpOnly cookie.

## Decisions (were open questions)

1. **No cutover in P1.** The engine keeps mailing `${BASE_URL}/auth/...`, so mailed links still open classic until
   the new app is served at `BASE_URL`. The web app answers the same `/auth/...` paths, so a later cutover needs no
   change here. The e2e specs read each link from Mailpit and open the same path on the web app's origin.
2. **`/signup` shows unless `GET /api/auth/meta` says `signup_disabled`.** If the meta call fails, the form shows
   (the engine still refuses a disabled sign-up).
3. **Two-step sign-in waits for M8b.** Until P1 is rebased on M8b, any `SigninError` from `signin()` after sign-up
   or invitation accept (including a two-step challenge) sends the user to `/login` (without the email: the
   sign-in page takes no email parameter, and P1 does not touch it). Follow-up: P1b routes the challenge into
   M8b's code step.
4. **Hard constraint (P1 only):** `features/auth/LoginPage.tsx` and `lib/auth/signin.ts` are not changed in P1.
   _Superseded by P1b:_ the sign-in page links are now in `LoginPage.tsx`; `signin.ts` is still unchanged.

## Build notes

- `/verify-email` and `/setup` check the gate in `beforeLoad` and move on to the other step or `/dashboard`.
- The gate caches only a pass. A not-ready result is checked again on each navigation (only during onboarding).
  If the engine can't be reached, the route loads anyway and the gate checks again next time. A 401 on
  `GET /api/auth/account` signs out (that path is excluded from the client's automatic 401 sign-out).
- The country list on `/setup` is a short built-in list (34 countries) with a default currency each; time zones
  come from the browser (`Intl.supportedValuesOf`), falling back to the Settings list.
- The CI web e2e job runs Mailpit (`axllent/mailpit`, SMTP 1025, API 8025) and sets `MAILPIT_URL`. Locally the
  mail specs skip when `MAILPIT_URL` is unset.

## P1b: sign-in page links

- **Sign-in page links.** `LoginPage` now has a "Forgot password?" link beside the Password label (to
  `/forgot-password`) and a "New here? Create an account" line under the form (to `/signup`). The sign-up line uses
  the same `auth/meta` query and cache key as `/signup` (`['auth-meta']`), so it shows only when the engine has
  sign-up on. While loading or if `auth/meta` fails it stays hidden. P1 deferred these links to keep `LoginPage`
  untouched.
- **Stale challenge on invite accept.** If someone who is already signed in accepts an invitation, the page clears
  any pending two-step challenge saved in this tab (`clearChallenge()` from `lib/auth/two-step.ts`, the same
  helper and storage key the sign-in flow uses) before it signs in as the new member. Otherwise an old challenge
  could linger and later send the code page the wrong token. The challenge format and the `/login/verify` and
  `/login/setup` routing are unchanged.
- Tests: `LoginPage.links.test.tsx` (links render; sign-up link hidden when sign-up is off or meta fails) and new cases
  in `AcceptInvitePage.test.tsx` (old challenge cleared when signed in, left alone when signed out). No new
  Playwright spec: the P1 e2e specs need a live engine and Mailpit, and the unit tests cover these links. The P1
  e2e criterion (acceptance item 8) still covers the P1 flows themselves.
