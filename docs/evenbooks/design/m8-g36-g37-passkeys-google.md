# M8 G36 and G37: passkey and Google sign-in in the web app

Workstream: M8 classic readiness (`m8-classic-readiness.md`, rows G36 and G37; owner Core, sign-in flows).
Status: draft 2026-12-15. Two implementation PRs: `ws/m8-g36-passkeys`, then `ws/m8-g37-google-signin`.

## Headline: the engine already does both

No new server module is needed. Upstream shipped passwordless passkey sign-in, passkey management and Google
OAuth; Evenbooks M8a already moved the Google callback to a URL fragment and put it through the same second step
as a password sign-in. The work is almost all in `packages/web`, plus one routing change for Google (section 3.4).

What web lacks today:

- `LoginPage.tsx` has no passkey or Google button. `fetchAuthMeta()` (`data/engine/onboarding.ts`) already reads
  `googleEnabled`, but nothing uses it on the sign-in page.
- `TwoStepSigninPages.tsx` cannot use the `webauthn` second-step method; a passkey-only account sees "works in the
  classic app" (`passkey-hint`) and can only use a recovery code.
- `SecurityPage.tsx` lists passkeys read-only (`listPasskeys()`) and sends the user to classic to change them.
- There is no `/auth/google/callback` page, and a Google-only account (no password) cannot turn on an
  authenticator app or add a first passkey here, because both need a fresh Google confirmation.

## 1. Engine endpoints (all exist; snake_case on the wire, `request()` camelises answers)

Public sign-in routes (`modules/Auth/Auth.controller.ts`, `@PublicRoute`, `@AuthThrottle`):

| Method and path                         | Body                                                       | Answer                                                                             |
| --------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `GET /api/auth/meta`                    | none                                                       | `{ signup_disabled, google_enabled }`                                              |
| `POST /api/auth/signin/passkey/options` | `{ remember_me? }`                                         | `{ challenge_token, options_json }` (discoverable, UV required)                    |
| `POST /api/auth/signin/passkey/verify`  | `{ challenge_token, credential_json }`                     | sign-in answer: `{ access_token, organization_id, tenant_id, user_id }`            |
| `POST /api/auth/signin/mfa/prepare`     | `{ challenge_token, method: "webauthn" }`                  | `{ method, ready, options_json }`                                                  |
| `POST /api/auth/signin/mfa/verify`      | `{ challenge_token, method: "webauthn", credential_json }` | sign-in answer                                                                     |
| `GET /api/auth/google`                  | browser navigation                                         | 302 to Google                                                                      |
| `GET /api/auth/google/callback`         | from Google                                                | 302 to `GOOGLE_AUTH_SUCCESS_REDIRECT_URL#...` or `..._FAILURE_REDIRECT_URL?error=` |

Signed-in passkey management (`two-factor/WebAuthn.controller.ts`, base `/api/auth/two-factor/webauthn`; API keys
are refused):

| Method and path               | Body                                                                                                           | Answer                                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET /`                       | none                                                                                                           | `{ credentials[], recovery_codes_remaining, has_password, totp_enabled, google_reauth_available }` |
| `POST /register/reauth/start` | none                                                                                                           | `{ challenge_token, options_json }` (confirm with an existing passkey)                             |
| `POST /reauth/google/start`   | none                                                                                                           | `{ redirect_url }` (Google-only accounts)                                                          |
| `POST /register/start`        | `{ password?, code?, recovery_code?, google_reauth_token?, reauth_challenge_token?, reauth_credential_json? }` | `{ challenge_token, options_json }` (creation options)                                             |
| `POST /register/confirm`      | `{ challenge_token, name, credential_json }`                                                                   | `{ credential, recovery_codes? }` (codes only on the first two-step method)                        |
| `PATCH /:id`                  | `{ name }` (max 100)                                                                                           | the credential                                                                                     |
| `POST /:id/delete/start`      | none                                                                                                           | `{ challenge_token, options_json }`                                                                |
| `POST /:id/delete`            | `{ password?, challenge_token?, credential_json?, code?, recovery_code? }`                                     | `{ access_token? }` (fresh token when this was the last two-step method)                           |

A credential is `{ id, name, device_type, backed_up, transports[], last_used_at, created_at }`.

Google is configured when both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set (`common/config/google.ts`);
`/auth/meta` reports it as `google_enabled`. Passkeys need no switch: the relying party comes from
`WEBAUTHN_RP_ID` / `WEBAUTHN_ORIGIN` (comma-separated) or `app.baseUrl`. Passkeys are bound to the host name, so a
passkey made in classic works in web on the same host.

## 2. Two-step interplay (what the engine does; web follows it)

- **Passkey sign-in skips the second step.** `verifyPasskeySignin` needs user verification (PIN or biometric), so
  the passkey counts as both steps; the answer is a session, never a challenge. This also holds when the company
  requires two-step: a person with a passkey already has a two-step method.
- **Google sign-in gets the same second step as a password.** The callback calls `twoFactorSignin.begin()`; if the
  person has two-step (or the company requires it and they have none) the fragment carries
  `challenge_token, purpose, expires_in, methods, default_method` instead of `token`. Google sign-in never sets
  "remember me".
- **Password sign-in with a passkey enrolled** offers `webauthn` among `available_methods`; G36 makes the web code
  page use it.
- **Adding a passkey** needs the password (when the account has one) and, when any two-step method exists, a
  second proof: an existing passkey, an authenticator code or a recovery code. A Google-only account with no
  two-step yet proves itself with a fresh Google sign-in (`google_reauth_token`).
- **Removing a passkey** needs the password (when set) plus a passkey, code or recovery code. Removing the last
  method turns two-step off, ends the other sessions and returns a fresh `access_token`, which web stores with the
  existing `keepFreshToken()`. If the company requires two-step the engine refuses
  (`WEBAUTHN_LAST_METHOD_REQUIRED`) and web shows that message.

## 3. Web screens

### 3.1 Sign-in page (`features/auth/LoginPage.tsx`)

Below the password form, a divider ("or") and two secondary buttons:

- **Sign in with a passkey.** Shown only when `browserSupportsWebAuthn()` is true. Calls `options`, then
  `startAuthentication({ optionsJSON })` from `@simplewebauthn/browser` (add `14.0.0`, the version classic uses),
  then `verify`, then `setSession()` and the usual `safeRedirect(search.redirect)`. Email is not typed, so web reads
  it from `GET /api/auth/account` before `setSession()` (the `Session.email` field is required).
- **Sign in with Google.** Shown only when `/auth/meta` says `google_enabled`; while meta loads, or if it fails, the
  button stays hidden. A plain link to `/api/auth/google` (full navigation, not `fetch`).
- `?error=<code>` on `/login` (the failure redirect) shows a message above the form: `account_inactive` "This
  account is turned off. Ask your company admin.", `no_active_workspace` "This account is not part of a company
  yet.", `access_denied` "Google sign-in was cancelled.", anything else "Google sign-in did not work. Try again or
  use your password." The code is matched against this fixed list; its text is never echoed.

### 3.2 Second step (`features/auth/TwoStepSigninPages.tsx`)

When `challenge.methods` includes `webauthn`, the code page shows "Use a passkey" first: `mfa/prepare` then
`startAuthentication` then `mfa/verify`. The `passkey-hint` text goes. Codes and recovery codes stay as fallbacks.
Required setup (`/login/setup`) stays authenticator-app only in this item; setting up a passkey there is a
follow-up.

### 3.3 Sign-in & security page (`features/security/SecurityPage.tsx`, `/account/security`)

The Passkeys card becomes editable. Rows: name, "Synced" badge when `backed_up`, added date, last used (or
"Never").

- **Add a passkey:** a dialog asks for a name (default from the browser, e.g. "This device") and the proof from
  section 2: the existing `ReauthDialog` pattern with a password field when `has_password`, and a factor picker
  (existing passkey, authenticator code, recovery code) when any method exists. Google-only accounts see "Confirm
  with Google" instead (3.4). Then `register/start`, `startRegistration`, `register/confirm`. When the answer has
  `recovery_codes`, show them with the existing recovery-codes panel.
- **Rename:** inline edit, `PATCH /:id`, 1 to 100 characters.
- **Remove:** a danger `ReauthDialog` (password when set; the factor may be this or another passkey via
  `/:id/delete/start`). On success, refetch the list and the two-step status; store any fresh token.
- The "use the classic app" sentence goes.

### 3.4 Google callback page (G37, new route `/auth/google/callback`)

Reads the fragment (and the query, for older engines), then clears it with `history.replaceState`:

- `token` present: build the session from `token, organization_id, tenant_id, user_id`, read the email from
  `/api/auth/account`, `setSession()`, go to `/`.
- `challenge_token` present: `saveChallenge()` with the methods and expiry and `email: ''` (there is no session
  yet to ask); go to `/login/verify` or `/login/setup` by `purpose`. When that step ends with an empty email, web
  reads it from `/api/auth/account` before `setSession()`, as in 3.1.
- `error` or nothing usable: go to `/login?error=<code>`.

Google re-confirmation for Google-only accounts: `reauth/google/start` returns a `redirect_url`; the engine's
callback sends the browser to `<success host>/preferences/security?webauthn_reauth=<token>` (hard-coded classic
path). The Security page reads `webauthn_reauth` (or `webauthn_reauth_error`), clears it from the address bar, and
uses it as `google_reauth_token` for the pending add-passkey or authenticator-app setup.

Routing changes (no engine code):

- Envoy: route the exact path `/auth/google/callback` to `web` (replacing the "302 to classic until G37" rule in
  `m8-web-image.md`), and the exact path `/preferences/security` to `web` before the `/preferences/` prefix rule.
- Web: alias `/preferences/security` to `/account/security`, keeping the query.
- Operator docs (`.env.example`, `UPGRADE.md`): `GOOGLE_AUTH_SUCCESS_REDIRECT_URL=<host>/auth/google/callback`,
  `GOOGLE_AUTH_FAILURE_REDIRECT_URL=<host>/auth/login` (Envoy already sends it on to `/login`); the Google console
  redirect URI stays `<host>/api/auth/google/callback`.

## 4. Session and tokens

Both flows end in the same `setSession()` as the password sign-in, so the classic cookie handoff
(`VITE_CLASSIC_HANDOFF`), switch-company and sign-out behave as today. The Google token travels only in the
fragment and is removed from history before anything else runs. Passkey `remember_me` follows the sign-in page's
existing choice (none today, so `false`).

## 5. Error states

| Case                                                             | Web shows                                                                |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------ |
| User closes the passkey prompt (`NotAllowedError`, `AbortError`) | Nothing; the button is ready again                                       |
| `WEBAUTHN_VERIFICATION_FAILED` at sign-in                        | "That passkey is not registered here. Use your password instead."        |
| `TWO_FACTOR_CHALLENGE_INVALID` / `WEBAUTHN_CHALLENGE_INVALID`    | "That took too long. Try again." and a fresh `options` call              |
| `USER_INACTIVE`                                                  | Same text as `account_inactive`                                          |
| 429                                                              | "Too many attempts. Wait a few minutes, then try again."                 |
| Add: wrong password or factor                                    | Field error in the dialog, dialog stays open                             |
| Add: `InvalidStateError` (already registered here)               | "This device already has a passkey for this account."                    |
| Remove: `WEBAUTHN_LAST_METHOD_REQUIRED`                          | "Your company requires two-step verification. Add another method first." |
| `WEBAUTHN_GOOGLE_REAUTH_REQUIRED` / `webauthn_reauth_error`      | "Confirm with Google again to continue." with the Google button          |
| Google callback with no token, challenge or error                | `/login` with the generic Google message                                 |

## 6. Tests

**Vitest (`packages/web`, `--maxWorkers=2`):**

- `lib/auth/passkey-api.test.ts`: each call's path and snake_case body; `credential_json` is the stringified
  browser answer; sign-in answer to `Session`.
- `LoginPage.test.tsx`: passkey button hidden without WebAuthn support; Google button hidden when meta says false,
  is pending or fails; each `?error=` code maps to its text and unknown codes get the generic text.
- `GoogleCallbackPage.test.tsx`: token fragment sets the session; challenge fragment saves the challenge and routes
  by `purpose`; error and empty fragments go to `/login`; the hash is cleared in every case.
- `TwoStepSigninPages.test.tsx`: `webauthn` in `methods` shows the passkey action; cancel keeps the page usable.
- `SecurityPage.test.tsx`: add, rename and remove with mocked `@simplewebauthn/browser`; proof fields follow
  `has_password` and existing methods; fresh token stored after the last removal; `webauthn_reauth` read and cleared.

**Server:** no new engine code. The existing specs (`WebAuthn.service.spec.ts`, `WebAuthn.sdk.spec.ts`,
`AuthGoogleSignin.service.spec.ts`, `Google.guard.spec.ts`) must stay green. `smoke_routing.py` gains the two new
Envoy exact paths.

**Playwright (`packages/web/e2e`, Chromium only):**

- `passkeys.spec.ts` (G36): open a CDP session, `WebAuthn.enable`, then `WebAuthn.addVirtualAuthenticator` with
  `{ protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified:
true, automaticPresenceSimulation: true }`. Sign up, add a passkey on the Security page (password proof), rename
  it, sign out, sign in with the passkey (no email typed), then sign in with the password and pass the second step
  with the passkey, then remove it and check two-step is off. A second test removes the authenticator mid-flow and
  checks the "not registered" message. Requires `WEBAUTHN_ORIGIN` to include the test origin.
- `google-signin.spec.ts` (G37): reads `/api/auth/meta`. When Google is off, asserts the button is hidden and stops.
  Either way it drives the callback page without Google: it signs in with a password through the API, then opens
  `/auth/google/callback#token=...&organization_id=...` and checks it lands signed in; it does the same with
  `#challenge_token=...` from a two-step user and finishes on `/login/verify`; and `/login?error=account_inactive`
  shows the message. When Google is on, `page.route('**/api/auth/google')` answers with a 302 to a callback
  fragment, so the button click is covered too.
- Re-run `get-in.spec.ts` and `mfa.spec.ts`; run `accounting_invariants.py` against the slot (no accounting rules
  change, but it is part of done).

## 7. PR split and acceptance criteria

### PR 1: `ws/m8-g36-passkeys`

1. Sign-in page shows "Sign in with a passkey" when the browser supports WebAuthn, and hides it otherwise.
2. A passkey sign-in with user verification signs in without a second step and lands on the redirect target.
3. The second-step page offers a passkey when `webauthn` is among the methods; the classic hint is gone.
4. Security page lists passkeys with name, synced badge, added and last-used dates.
5. A person can add a passkey with the proof the engine asks for; first-method recovery codes are shown once.
6. A person can rename a passkey (1 to 100 characters) and remove one with password and second factor; removing
   the last method keeps this session signed in with the fresh token.
7. Every error in section 5 that applies to passkeys shows our wording; no "use the classic app" text remains for
   passkeys.
8. Vitest and `passkeys.spec.ts` pass against a live slot; `get-in.spec.ts` and `mfa.spec.ts` still pass.

### PR 2: `ws/m8-g37-google-signin`

1. "Sign in with Google" shows only when `/auth/meta` reports Google on.
2. A Google sign-in without two-step lands signed in on web; the token is gone from the address bar and history.
3. A Google sign-in with two-step (or a company rule) continues on `/login/verify` or `/login/setup`.
4. Failure codes on `/login?error=` show fixed, friendly text.
5. A Google-only account can confirm with Google on the Security page and then add a passkey or turn on an
   authenticator app, without classic.
6. Envoy sends `/auth/google/callback` and `/preferences/security` to web; `smoke_routing.py` checks both.
7. `.env.example` and `UPGRADE.md` give the web redirect URLs.
8. Vitest and `google-signin.spec.ts` pass (skip-if-unconfigured branch on CI); G36 and G37 rows move to "Closed"
   in `m8-classic-readiness.md`.

## 8. Open questions

1. Offer passkey setup on the required-setup page (`/login/setup`) now, or keep it authenticator-app only?
2. Use browser autofill for passkeys (conditional mediation on the email field) as well as the button?
3. PR 2 depends on the Envoy layout from the classic move (part 3). If that lands later, PR 2 ships the web pages
   and the Envoy rules go in with part 3.
