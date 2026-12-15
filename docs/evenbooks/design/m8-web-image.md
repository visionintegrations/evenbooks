# M8: web production image and the `/classic` move

Status: PR 1 merged; PR 2 and PR 3 built. Input: the "Steps to move classic to `/classic`" in
`m8-classic-readiness.md` (branch `docs/m8-classic-readiness`). This note turns those steps into three PRs.

## Problem

- `packages/web` (the new app) has no production image. Self-hosted stacks only run the classic `webapp` image.
- Envoy (`docker/envoy/envoy.yaml`) sends `/api` to `server` and everything else to `webapp`.
- So on a real stack the server's web-only links are broken today. `/portal/...`, `/invoice/...` and
  `/estimate/...` share links land on classic, which has no such routes, unless an operator sets
  `OB_PORTAL_BASE_URL` to a separate web host.
- Goal: serve `packages/web` at `/`, serve classic at `/classic` until it is removed, and keep sign-in, invites,
  password reset, email links, PDF and attachment links and existing installs working.

## What exists today (read, not run)

| Area                  | Finding                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Classic image         | `packages/webapp/Dockerfile`: node 22 build (`pnpm run build:webapp`), then `nginx:alpine` with `nginx/sites/default.conf` (`try_files $uri /index.html`) on port 80.                                                                                                                                                                              |
| Classic build         | Vite, not CRA (`packages/webapp/vite.config.ts`). No `base` set, so assets are `/assets/...`. `loadEnv(mode, dir, '')` reads the process environment too.                                                                                                                                                                                          |
| Classic routers       | Two: `BrowserRouter` in `src/index.tsx` and `Router` with `createBrowserHistory()` in `src/components/AppRouter.tsx`. Neither has a basename.                                                                                                                                                                                                      |
| Classic absolute URLs | `window.location` to `/` in `GoogleAuthCallback.tsx` and `ee/workspaces/hooks/useSwitchOrganization.tsx`; `/auth/login` in `services/auth-session.ts`; `/preferences/billing` in `GlobalErrors.tsx` (hosted only); `/icons/currency-flags/...` in `components/Tags/FlagIcon.tsx`. `index.html` assets are rewritten by Vite. No raw `href="/..."`. |
| Classic session       | Cookies `token`, `organization_id`, `tenant_id`, `authenticated_user_id` (path `/`, js-cookie). The auth reducer reads them at boot. Redux state in `localStorage` key `application_state`.                                                                                                                                                        |
| Web build             | Vite, `base` unset (`/`), TanStack Router without `basepath`. API is same-origin `/api` (`lib/api/client.ts`). Build-time env only: `VITE_SHOW_PLANNED`, `VITE_FEEDBACK_URL`, `VITE_DOCS_URL`. `sourcemap: true`. Types come from `shared/sdk-ts/src/schema.ts` by path mapping, so no SDK build step.                                             |
| Web session           | `localStorage` key `evenbooks.session` (`lib/auth/session.ts`), one write point: `setSession()`. Bearer header only.                                                                                                                                                                                                                               |
| Server auth           | JWT from the `Authorization` header only (`Jwt.strategy.ts`). Cookies are never read, so a cookie copy adds no CSRF risk.                                                                                                                                                                                                                          |
| Compose               | `docker-compose.prod.yml` (upstream) has `proxy`, `webapp`, `server`, ... `docker-compose.evenbooks.yml` (ours) swaps in Evenbooks images and turns watchtower off. Operators start services by name.                                                                                                                                              |
| GHCR                  | `.github/workflows/release-images.yml` (ours, M8-ops): matrix of `evenbooks-server` and `evenbooks-webapp`.                                                                                                                                                                                                                                        |
| CI                    | Classic Playwright (`e2e.yml`) runs on `vite preview --port 4000` at `/`. Web Playwright (`web-e2e.yml`) runs on the web dev server. Neither uses Envoy or the images.                                                                                                                                                                             |
| Slots                 | `C:/AI/bookkeeping-platform/stacks/slot.py` starts `... server webapp proxy`, overrides `proxy` ports with `!override` and sets `BASE_URL`.                                                                                                                                                                                                        |

### Links the server generates

| Link                                                                   | Source                                                       | Today   | After the switch                             |
| ---------------------------------------------------------------------- | ------------------------------------------------------------ | ------- | -------------------------------------------- |
| `/auth/reset_password/:token`                                          | `AuthMailMessages.esrvice.ts`                                | classic | web serves it                                |
| `/auth/email_confirmation?token&email`                                 | `AuthMailMessages.esrvice.ts`                                | classic | web serves it                                |
| `/auth/invite/:token/accept`                                           | `SendInviteUsersMailMessage.service.ts`                      | classic | web serves it                                |
| `/estimate/:token`, `/invoice/:token`, `/portal/...`                   | `ob/Estimates`, `ob/Portal`, `ob/Payments` (`portalBaseUrl`) | broken  | web serves it                                |
| `/payment/:linkId`                                                     | `SaleInvoices/constants.ts` (`PUBLIC_PAYMENT_LINK`)          | classic | Envoy 302 to `/classic/payment/:linkId`      |
| `/items/:id/edit`                                                      | `ItemReorderPointNotification.service.ts`                    | classic | Envoy 302 to `/classic/items/:id/edit`       |
| `/auth/google/callback#token=...`                                      | `GOOGLE_AUTH_SUCCESS_REDIRECT_URL`                           | classic | Envoy 302 to `/classic/auth/google/callback` |
| `/auth/login?error=...`                                                | `GOOGLE_AUTH_FAILURE_REDIRECT_URL`, classic 401 handler      | classic | Envoy 302 to `/login`                        |
| `/preferences/security?webauthn_reauth=...`                            | `Auth.controller.ts`, `Google.guard.ts` (Google re-auth)     | classic | Envoy 302 to `/classic/preferences/...`      |
| `/preferences/billing`, `/preferences/payment-methods/stripe/callback` | Stripe billing (hosted only), `STRIPE_PAYMENT_REDIRECT_URL`  | classic | Envoy 302 to `/classic/preferences/...`      |

PDFs and attachments are not affected. PDFs come from `/api/...`. Attachment downloads use presigned storage URLs
(classic) or `/api/ob/attachments` (web). Browsers keep the `#fragment` across a redirect that has none, so the
Google token survives the 302.

## Decisions

1. **Web image: static build behind nginx, like classic.** New `packages/web/Dockerfile` (node 22 build stage,
   `pnpm install --frozen-lockfile --ignore-scripts --filter @evenbooks/web...`, `vite build`, then `nginx:alpine` on
   port 80) and `packages/web/nginx/default.conf`: SPA fallback `try_files $uri /index.html`, `index.html` with
   `Cache-Control: no-cache`, `/assets/` with one year `immutable`, gzip on. Security headers stay in Envoy.
   - Alternative: serve the web build from the server or from Envoy directly. Rejected: mixes concerns and Envoy
     cannot do SPA fallback cleanly.
   - Alternative: `nginx-unprivileged` on 8080. Rejected for now: same base as classic keeps one pattern.
   - As built (PR 1): the image runs `vite build`, not `pnpm build` (`tsc -b && vite build`). The root
     `.dockerignore` (upstream) drops `tsconfig*.json` except `tsconfig.json`, and test files, so `tsc -b` cannot run
     in the image; `typecheck.yml` already gates types. `--ignore-scripts` skips the root `prepare` (husky), which is
     not installed by the filtered install. Only `shared/sdk-ts` is copied besides `packages/web` (web imports its
     schema as types only).
2. **Build-time config only.** `VITE_SHOW_PLANNED` defaults to `false`; `VITE_FEEDBACK_URL` and `VITE_DOCS_URL`
   are Dockerfile `ARG`s. Runtime config (an injected `env.js`) waits until an operator needs it.
3. **Image names: keep `evenbooks-webapp` for classic, add `evenbooks-web`.** Renaming classic would break every
   operator's `EVENBOOKS_WEBAPP_IMAGE`. The OCI titles say "Evenbooks web" and "Evenbooks classic web".
4. **Compose: the `web` service lives only in `docker-compose.evenbooks.yml`.** It is ours, so no upstream edit,
   and upstream has no web image to name in the prod file. It joins `bigcapital_network`, uses
   `${EVENBOOKS_WEB_IMAGE:-evenbooks/web:dev}` and watchtower off. Container name `bigcapital-web`, like the others.
   - During PR 1 and 2 `proxy` does not depend on `web`: operators start the preview by name (`up -d web`). A
     `depends_on` would make `up -d ... proxy` fail on installs with no web image yet, taking port 80 down with it.
   - PR 3 adds `web` to `proxy.depends_on`, once port 80 needs it. `docker compose config` merges that list with
     the prod file's (`server`, `webapp`, `web`) rather than replacing it.
5. **Classic gets its base path at build time, default `/`.** `vite.config.ts` sets
   `base: env.VITE_BASE_PATH || '/'`. Both classic routers take `basename` from `import.meta.env.BASE_URL`. The few
   absolute URLs use `import.meta.env.BASE_URL`. With the default, dev, CI and Playwright are unchanged.
   - The classic Dockerfile gets `ARG VITE_BASE_PATH`. It stays `/` in PR 2 and flips to `/classic/` in PR 3.
   - Alternative: a second classic Dockerfile. Rejected: two build files to keep in step for a package we delete.
6. **Envoy strips `/classic` before classic's nginx.** Route `/classic/` uses `prefix_rewrite: "/"`, so classic's
   `default.conf` stays untouched. Browser URLs keep `/classic/...`; nginx sees `/assets/...` and `/invoices`.
7. **Redirects in Envoy, not in the server.** Server link paths stay as they are, so no server file changes and
   old emails still work. Envoy answers classic-only targets with a 302 (not 301, so browsers do not cache it and
   the rules can be removed with classic). Query strings are kept.
8. **Bookmarked classic pages: a web "page not found" with a way out.** A new web not-found page offers "Open this
   page in the classic app" (`/classic` + the same path and query). No silent redirect, so a typo in web does not
   bounce into classic. Common classic paths with a web twin (for example `/invoices/:id/edit` to `/invoices/$id`)
   get a small compat map in `packages/web/src/app/classic-paths.ts`.
9. **Sign-in handoff: web writes classic's cookies.** `setSession()` also sets `token`, `organization_id`,
   `tenant_id` and `authenticated_user_id` (path `/`, `SameSite=Lax`, `Secure` on https) and clears them on sign-out.
   Opening `/classic` then needs no second sign-in. This does widen exposure: cookies are scoped to the host, not
   the port, so any app on any port of the host can read the token, and on plain http the browser sends it in
   cleartext to every port. (The server ignores cookies, so it adds no CSRF risk.) So the write is opt-in at build
   time (`VITE_CLASSIC_HANDOFF=true`): off in PR 2, turned on in the web image by PR 3 when classic moves under
   `/classic`. Clearing on sign-out always runs, since it only deletes.
   - Not done: classic to web. Signing in on classic (for example with Google, G37) does not sign in web. Signing
     out of classic does not sign out web.
   - Alternative: ask the user to sign in again at `/classic`. Rejected: every "use the classic app" message
     becomes a dead end.
10. **Side-by-side first.** PR 1 adds a second Envoy listener (container port 8080) with the final layout minus
    `/classic`. It is not published by default, so no install gets a new host port. Slots publish it for the smoke.
    PR 3 removes it. As built, the listener reuses port 80's baseline response headers through a YAML anchor
    (`&baseline_headers`), so the two cannot drift; `envoy --mode validate` on v1.30 accepts it.

## PR split

### PR 1: web image, compose service, GHCR, preview listener (no change on port 80)

| File                                      | Owner     | Change                                                                                                               |
| ----------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------- |
| `packages/web/Dockerfile`                 | Evenbooks | New. Build stage copies root manifests, `shared/sdk-ts`, `packages/web`; nginx stage serves `dist`.                  |
| `packages/web/nginx/default.conf`         | Evenbooks | New. SPA fallback, cache headers, gzip.                                                                              |
| `docker-compose.evenbooks.yml`            | Evenbooks | New `web` service (no `proxy.depends_on` yet); header comment gets the web build command and `web` in the `up` list. |
| `docker/envoy/envoy.yaml`                 | upstream  | New `web` cluster; listener `web_preview` on 8080: `/api` to server, else to `web`. Port 80 untouched.               |
| `.github/workflows/release-images.yml`    | Evenbooks | Matrix entry `evenbooks-web`; classic entry retitled.                                                                |
| `.github/workflows/web-image.yml`         | Evenbooks | New PR check: build the web image (no push), run it, curl `/`, a deep route and an asset.                            |
| `docs/evenbooks/INSTALL.md`, `UPGRADE.md` | Evenbooks | `EVENBOOKS_WEB_IMAGE`, `web` in the `up` and `pull` lists, how to try the preview listener.                          |
| `packages/web/README.md`                  | Evenbooks | "Production image" section.                                                                                          |
| `docs/evenbooks/UPSTREAM_DIFF.md`         | Evenbooks | Row for `envoy.yaml`.                                                                                                |

Test plan:

- CI: `web-image.yml` green; `web-unit.yml`, `lint.yml`, `typecheck.yml`, `format-check.yml` unchanged and green.
- `docker compose -f docker-compose.prod.yml -f docker-compose.evenbooks.yml config` shows `web`, and
  `proxy.depends_on` is still only `server` and `webapp`.
- Live slot (`slot.py acquire`, `up N` with a slot override that also publishes `127.0.0.1:<port+100>:8080`): port
  80 still serves classic; the preview port serves web; sign in on the preview, open an invoice, print its PDF,
  upload and download an attachment, open a `/portal/...` link. With no web image, `up -d proxy` still starts.
- `slot.py invariants N --worktree <this worktree>`: passes unchanged (no engine change).

### PR 2: classic base path and session handoff (still no change on port 80)

| File                                                                   | Owner     | Change                                                                                              |
| ---------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------- |
| `packages/webapp/vite.config.ts`                                       | upstream  | `base: env.VITE_BASE_PATH \|\| '/'`.                                                                |
| `packages/webapp/src/index.tsx`                                        | upstream  | `BrowserRouter basename` from `import.meta.env.BASE_URL`.                                           |
| `packages/webapp/src/components/AppRouter.tsx`                         | upstream  | `createBrowserHistory({ basename })`.                                                               |
| `packages/webapp/src/containers/Authentication/GoogleAuthCallback.tsx` | upstream  | `replace('/')` becomes `replace(import.meta.env.BASE_URL)`.                                         |
| `packages/webapp/src/ee/workspaces/hooks/useSwitchOrganization.tsx`    | upstream  | Same for `assign('/')`.                                                                             |
| `packages/webapp/src/components/Tags/FlagIcon.tsx`                     | upstream  | Flag path from `import.meta.env.BASE_URL`.                                                          |
| `packages/webapp/Dockerfile`                                           | upstream  | `ARG VITE_BASE_PATH=/` passed to the build as `ENV`.                                                |
| `packages/web/src/lib/auth/session.ts` (+ test)                        | Evenbooks | Mirror the session into classic's cookies; clear them on sign-out.                                  |
| `.github/workflows/web-image.yml`                                      | Evenbooks | Job: `VITE_BASE_PATH=/classic/ pnpm build:webapp`, check `dist/index.html` uses `/classic/assets/`. |
| `docs/evenbooks/UPSTREAM_DIFF.md`                                      | Evenbooks | One row for the seven classic files.                                                                |

`services/auth-session.ts` stays as is on purpose: its `/auth/login` reaches Envoy and, after PR 3, lands on the
web sign-in page. `GlobalErrors.tsx` (`/preferences/billing`) is hosted-only and left alone.

Test plan:

- CI: `e2e.yml` (classic Playwright at `/`) and `screenshots.yml` pass unchanged, which proves the default is a
  no-op. `web-unit.yml` covers the cookie mirror (set on sign-in, on token swap, cleared on sign-out, `Secure` on
  https). `lint.yml` and `typecheck.yml` pass for `packages/webapp`.
- Live slot: build classic with `--build-arg VITE_BASE_PATH=/classic/` into a slot-only tag and route it with a
  slot-local Envoy file. Check deep reload, lazy chunks, currency flags, locale switch, Google callback page, switch
  company. Then sign in on web and open `/classic/`: no second sign-in.
- Invariants unchanged.

As built (PR 2):

- **Envoy routes `/classic` now, on both listeners** (`docker/envoy/envoy.yaml`): path `/classic` 302 to
  `/classic/`, prefix `/classic/` to `webapp` with `prefix_rewrite: "/"`. So a classic image built with
  `VITE_BASE_PATH=/classic/` works at `/classic/` on port 80 and on the 8080 preview with the repo's Envoy file, no
  slot-local copy. With the default `/` build nothing links there. PR 3 keeps these routes and changes only `/`.
- **`public/preload-theme.js`** (upstream, an eighth classic file) checks for the payment page relative to the base
  path, so `/classic/payment/...` keeps its light theme.
- **Cookie mirror** lives in `packages/web/src/lib/auth/classic-cookies.ts`, called from `setSession()` and once on
  module load (refresh). Writing needs `VITE_CLASSIC_HANDOFF=true` at build time (web `Dockerfile` `ARG`, default
  `false`); clearing on sign-out is unconditional. Session cookies (no expiry), written again on every web load
  while the web session lasts. Only `mode: 'api'` sessions are written; a sample-data session leaves them alone. A
  missing `tenantId`/`userId` removes that cookie. Cookies ignore the port, so the handoff also works from the 8080
  preview to port 80 on the same host (see decision 9 for what that exposes).
- **Same scheme for both apps.** `Secure` follows the web app's protocol. Web on https writes `Secure` cookies a
  classic served over http cannot read; web on http writes cookies sent in cleartext. Serve web and classic on the
  same scheme (https in production).
- **The mirror overwrites classic's own cookies** (classic writes them with a 1, 30 or 365-day expiry; the mirror
  replaces them with session cookies on sign-in and on every web load). **Signing out of web signs classic out
  too.** Both accepted: the handoff is one-way by design, web is the source of truth.
- **Web theme script**: the inline pre-paint theme script in `packages/web/index.html` moved to
  `packages/web/public/theme-init.js`, loaded with a plain `<script src>` in `<head>` (blocking, so no light flash),
  because the CSP is `script-src 'self'`.
- CI: the classic `/classic/` build is a second job in `web-image.yml` (`packages/webapp/**` added to its paths).
- **PR 3 checklist:** Envoy redirects for classic's root-relative exits: `/auth/login` from the 401 handler
  (`packages/webapp/src/services/auth-session.ts:47`) and `/preferences/*` (`GlobalErrors.tsx:103`, hosted billing),
  plus `VITE_CLASSIC_HANDOFF=true` in the web image.

### PR 3: the switch (`/` to web, `/classic` to classic)

| File                                                                                                               | Owner     | Change                                                                                            |
| ------------------------------------------------------------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------- |
| `docker/envoy/envoy.yaml`                                                                                          | upstream  | Port 80 routes below. Remove `web_preview`.                                                       |
| `docker-compose.evenbooks.yml`                                                                                     | Evenbooks | Add `web` to `proxy.depends_on` (merges with the prod file's list).                               |
| `packages/webapp/Dockerfile`                                                                                       | upstream  | `ARG VITE_BASE_PATH=/classic/`.                                                                   |
| `packages/web/src/features/not-found/*` (+ router)                                                                 | Evenbooks | Not-found page with "Open this page in the classic app".                                          |
| `packages/web/src/app/classic-paths.ts` (+ test)                                                                   | Evenbooks | Compat map for classic paths with a web twin.                                                     |
| `packages/web/src/features/security/SecurityPage.tsx`, `features/auth/TwoStepSigninPages.tsx`, `lib/api/errors.ts` | Evenbooks | "Use the classic app" texts link to `/classic/...`.                                               |
| `packages/web/e2e/classic-handoff.spec.ts`                                                                         | Evenbooks | Sign in on web, follow a classic link, land signed in; skips when `/classic/` is not served.      |
| `scripts/evenbooks/smoke_routing.py`                                                                               | Evenbooks | Curl every row of the routing table below and the server link table; exit non-zero on a mismatch. |
| `README.md`                                                                                                        | upstream  | Layout and the `up` list.                                                                         |
| `docs/evenbooks/INSTALL.md`, `UPGRADE.md`, `KNOWN_ISSUES.md`, `ROADMAP.md`                                         | Evenbooks | New layout; upgrade note; classic Playwright runs at `/` in CI only.                              |
| `AGENTS.md`, `packages/web/README.md`                                                                              | Evenbooks | `packages/webapp` row: served at `/classic`.                                                      |
| `docs/evenbooks/UPSTREAM_DIFF.md`                                                                                  | Evenbooks | Rows for `envoy.yaml`, the Dockerfile default and `README.md`.                                    |

Port 80 routes, in order:

| Match                                                         | Action                                                                 |
| ------------------------------------------------------------- | ---------------------------------------------------------------------- |
| prefix `/api`                                                 | `server`                                                               |
| path `/classic`                                               | 302 to `/classic/`                                                     |
| prefix `/classic/`                                            | `webapp`, `prefix_rewrite: "/"`                                        |
| path `/auth/login`, `/auth/register`, `/auth/register/verify` | 302 to `/login`, `/signup`, `/verify-email`                            |
| path `/auth/google/callback`                                  | 302 to `/classic/auth/google/callback` (until G37)                     |
| prefix `/payment/`, `/preferences/`, `/items/`                | 302 to `/classic/payment/`, `/classic/preferences/`, `/classic/items/` |
| prefix `/`                                                    | `web`                                                                  |

Test plan:

- CI: all of PR 2's jobs. CI has no Envoy or classic, so `web-e2e.yml` skips the new spec; it runs against a live
  slot with `E2E_REQUIRE_CLASSIC=1` (fails instead of skipping). A CI job that runs it behind Envoy is a follow-up.
- Live slot, fresh stack and an upgraded one (start on main, create a company, then upgrade images and compose
  files the way `UPGRADE.md` says):
  - `python scripts/evenbooks/smoke_routing.py http://localhost:<port>` passes.
  - Real mails from the slot's mail catcher, opened in a browser: password reset, invite accept, email
    confirmation, a `/portal/...` link and a classic `/payment/...` link.
  - Sign-in with two-step verification on web; sign out; old session in classic is gone.
  - `packages/web` Playwright `get-in.spec.ts`, `portal.spec.ts`, `send-print.spec.ts`,
    `register-attachments.spec.ts` and `classic-handoff.spec.ts` with `WEB_BASE_URL` at the slot.
  - PDF print from web and from `/classic`.
- `slot.py invariants N --worktree <worktree>` passes (the API path is unchanged).

As built (PR 3):

- **Envoy:** port 80 has the routes in the table above, in that order; `web_preview` (8080) and the
  `&baseline_headers` anchor are gone. `envoy --mode validate` (v1.30) passes. Redirects use `path_redirect` or a
  redirect `prefix_rewrite` with `response_code: FOUND`; Envoy keeps the query string on both.
- **Compose:** `proxy.depends_on: [web]` in the overlay (merged: `server`, `web`, `webapp`). Owner decision (open
  question 3): image variables default to the GHCR release images of `${EVENBOOKS_VERSION:-1.0.0}`, not `latest` and
  not local `:dev` names. The literal is bumped when a release is tagged. Local builds set the three
  `EVENBOOKS_*_IMAGE` variables (README, INSTALL).
- **Images:** classic `ARG VITE_BASE_PATH=/classic/`; web `ARG VITE_CLASSIC_HANDOFF=true`.
- **Share links:** no change needed. `portalBaseUrl()` falls back to `BASE_URL`, which now serves web, so
  `/invoice/...`, `/estimate/...` and `/portal/...` links work with `OB_PORTAL_BASE_URL` unset. INSTALL says to unset
  it if it pointed at the old preview port.
- **Failed Google sign-in** (owner decision, open question 2): `/auth/login?error=<code>` reaches web `/login`, which
  shows a plain message per code (`account_inactive`, `access_denied`, anything else); the raw code is never shown.
- **Classic links in web:** Sign-in & security (passkeys) links to `/classic/preferences/security`; the passkey hint
  on the two-step page links to `/classic/auth/login`. `lib/api/errors.ts` messages stay text.
- **Playwright:** `packages/web/e2e/classic-handoff.spec.ts` signs in through the web form, checks the four cookies,
  follows the passkeys link and opens `/classic/` signed in, then signs out of web and checks classic asks for
  sign-in. It skips unless `/classic/` returns classic's `index.html` (`/classic/assets/`); with
  `E2E_REQUIRE_CLASSIC=1` (live slot runs) it fails instead. CI does not run it for real (no Envoy, no classic).
- **Not built in PR 3** (follow-ups): the web not-found page with "Open this page in the classic app" (unknown paths
  still show the placeholder page), `app/classic-paths.ts`, `scripts/evenbooks/smoke_routing.py`, and a CI job
  that runs `classic-handoff.spec.ts` behind Envoy with classic built for `/classic/` (`E2E_REQUIRE_CLASSIC=1`).
- **Follow-up (owner decision, open question 1):** `/payment/:linkId` links stay in classic for now (Envoy 302 to
  `/classic/payment/...`). Moving them to the web `/invoice/...` page is a later server change
  (`PUBLIC_PAYMENT_LINK`, an upstream file).
- Open question 4 needs nothing in code.

## Risks and rollback

- **Image and compose out of step.** A `/classic/` classic image behind an old `envoy.yaml` (or the reverse) breaks
  classic. `UPGRADE.md` says to move compose files and all three images together. The release notes say it too.
- **`EVENBOOKS_WEB_IMAGE` unset.** Before PR 3 the default `evenbooks/web:dev` did not exist on a pulled install,
  so `up` failed loudly. From PR 3 the default is the release image of `EVENBOOKS_VERSION`, so a pulled install
  works; a local build must set the variables, or compose pulls the release images instead.
- **Google sign-in users** still land in classic until G37. They can reach web only by signing in there with a
  password or after G37.
- **Old bookmarks** without a web twin show the not-found page with the classic link. No data risk.
- **Cookie mirror drift:** if classic changes its cookie names upstream, the handoff silently stops. The PR 2 unit
  test pins the names; the PR 3 Playwright spec catches it live.
- **slot.py** (outside the repo) must learn the `web` service: add it to `STACK_SERVICES`, give it a container name,
  build `evenbooks/web:dev`, and publish port 8080 during PR 1 and 2.
- **Rollback:** revert PR 3 (Envoy and the Dockerfile default), rebuild classic, `up -d webapp proxy`. PR 1 and 2
  are inert on port 80 and can stay. Accounting data is never touched by any of the three PRs.

## Upstream files touched

Eight distinct files, each gets an `UPSTREAM_DIFF.md` row:

1. `docker/envoy/envoy.yaml` (PR 1, PR 3; already in the log)
2. `packages/webapp/Dockerfile` (PR 2, PR 3)
3. `packages/webapp/vite.config.ts` (PR 2)
4. `packages/webapp/src/index.tsx` (PR 2)
5. `packages/webapp/src/components/AppRouter.tsx` (PR 2)
6. `packages/webapp/src/containers/Authentication/GoogleAuthCallback.tsx` (PR 2)
7. `packages/webapp/src/ee/workspaces/hooks/useSwitchOrganization.tsx` (PR 2)
8. `packages/webapp/src/components/Tags/FlagIcon.tsx` (PR 2)

Plus `README.md` (PR 3; already in the log). No server file, no `docker-compose.prod.yml`, no `.env.example`, no
`e2e.yml` or `screenshots.yml` change.

## Open questions

Answered by the owner for PR 3 (see "As built (PR 3)"):

1. Is a 302 to `/classic/payment/...` right for upstream payment links, or should `PUBLIC_PAYMENT_LINK` point at the
   web `/invoice/...` page (a server change, upstream file)? **Keep the 302 for now; moving them is a follow-up.**
2. Should the web sign-in page show the `?error=` from a failed Google sign-in, or wait for G37? **A plain message.**
3. Should `EVENBOOKS_WEB_IMAGE` (and the others) default to the GHCR `latest` tag instead of a local `:dev` name?
   **The release version tag, not `latest`.**
4. Ship the switch in the next minor release, or wait until G36 and G37 close so no sign-in path ends in classic?
   **Nothing to do in code.**
