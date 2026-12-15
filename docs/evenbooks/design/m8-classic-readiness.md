# Classic removal readiness (2026-12-15)

Status: re-audit of [m8-web-parity.md](m8-web-parity.md) against `main` at `ecc9d7a3a`. Docs only. It answers two
questions: what can a user still do only in `packages/webapp` (classic), and what is left to move classic to
`/classic` and then delete it.

## Method

1. Each gap row G1 to G35 in the parity note was checked against `packages/web/src/router.tsx`, the "+ New" menu
   (`src/app/new-menu.ts`), the data layer and the merge log (`git log origin/main`).
2. Classic's route tables were swept again (`packages/webapp/src/routes/dashboard.tsx`, `preferences.tsx`,
   `authentication.tsx`), plus every place where `packages/web` tells the user to "use the classic app".
3. Hosted-only items stay out of scope as before: billing, SMS, the AI assistant.

## Gaps closed since the audit (33 of 35 closed or dropped)

| Gap                                                    | Evidence in `packages/web`                                                       | PR                             |
| ------------------------------------------------------ | -------------------------------------------------------------------------------- | ------------------------------ |
| G1 bank deposit, G11 transfer, G20 credit card forms   | `/bank-deposits`, `/transfers`, `/credit-card-credits`, `/pay-down-credit-card`  | #77                            |
| G2 sign-up, reset, invitations; G3 company setup       | `/signup`, `/auth/reset_password/$token`, `/auth/invite/$token/accept`, `/setup` | #72, #78                       |
| G4 email and G5 print sales forms                      | Save and send dialog, Print or Preview                                           | #76                            |
| G6 two-step sign-in                                    | `/login/verify`, `/login/setup`, `/account/security`                             | #62, #71                       |
| G7 credit memo, G10 vendor credit                      | `/credit-memos`, `/vendor-credits`, credits in Receive payment and Pay bills     | #75, #82, #93                  |
| G8 sales receipt, G13 refund receipt                   | `/sales-receipts`, `/refund-receipts`                                            | #82, #90                       |
| G9 users and roles, G23 profile                        | `/settings/users`, role editor, `/account/profile`                               | #83, #91                       |
| G12 register, G17 attachments                          | `/register/$accountId`, `/attachments`                                           | #89                            |
| G14 bill payments, G15 received payments, G16 search   | `/bill-payments/$id`, `/payments/$id`, engine-backed top-bar search              | #81                            |
| G18 form styles, G19 inventory adjustment              | `/settings/forms`, `/inventory-adjustments`                                      | #100                           |
| G21 export, G26 classes and locations, G28 audit log   | `/export`, `/classes`, `/locations`, `/audit-log`; placeholder pages gone        | #95                            |
| G24 switch company, G27 account numbers, G29 templates | `/switch-company`, Settings → Advanced, Make recurring on journal entries        | #111                           |
| G30 warehouses and branches, G31 landed cost           | Dropped by ADR-0003; web fills the primary branch and warehouse                  | #97, #99                       |
| G32 API keys                                           | `/settings/api-keys`                                                             | #99 (web), #84 (engine checks) |
| G33 bill approvals, G34 portal finish, G35 mileage     | Approvals on bills, portal Viewed and fee void, billable trips                   | #54, #70, #112                 |

## Remaining gaps

Owner is the best-fit team from the parity note's split: Core = sign-in flows, users and settings; Ops = send and
print, import, inventory and forms; Banking = money movement, bank and reports; Sales = credits, receipts, recurring
and year-end. G36 to G40 are new; the sweep found them, the first audit did not list them. G40 is out of scope.

| #   | What classic does                                                                                                                                                      | What web lacks                                                                                                                                                                                                    | Size | Owner                                                                                |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------ |
| G22 | Write off an invoice as bad debt, and undo it                                                                                                                          | In flight: Core, PR #113 (not merged)                                                                                                                                                                             | S    | Core (P9b owner)                                                                     |
| G25 | Currencies, exchange rates, foreign-currency documents, realized and unrealized gain or loss reports                                                                   | Customers have a currency field; forms and reports are single-currency                                                                                                                                            | L    | Sales (the M8-FX workstream in ADR-0003)                                             |
| G36 | Sign in with a passkey; add and remove passkeys                                                                                                                        | Sign-in offers recovery codes only; Sign-in & security lists passkeys but sends the user to classic to change them                                                                                                | M    | Core (sign-in flows)                                                                 |
| G37 | Sign in with Google (`/auth/google/callback`); Google accounts set up two-step sign-in                                                                                 | No Google button, though the engine reports `googleEnabled`; a Google account is told to set up two-step sign-in in classic                                                                                       | M    | Core (sign-in flows)                                                                 |
| G38 | Import expenses, estimates, sales receipts, credit notes, payments received, bill payments, vendor credits, journal entries, item categories and tax rates from a file | ◐ `m8-g38-import.md`: every listed type imports (slice 2 added payments received, bill payments, vendor credits, item categories and tax rates); unapplied payments and transaction-level discounts still missing | M    | Ops (import)                                                                         |
| G39 | Default accounts for new items (numbering and default notes done in #120)                                                                                              | Done: Settings → Sales → Products and services sets them; new items start with them ([design](m8-g39-item-default-accounts.md))                                                                                   | S    | Ops (item defaults)                                                                  |
| G40 | Remove landed-cost allocations from a bill                                                                                                                             | The delete error tells the user to use classic or the API; after classic goes, only the API is left                                                                                                               | S    | Out of scope: landed cost is dropped from the new app (decided 2026-12-14); API only |

## Steps to move classic to `/classic`

Today Envoy (`docker/envoy/envoy.yaml`) sends `/api` to the server and `/` to the classic `webapp` image. The new
app has no production image yet.

1. **Image:** add a `packages/web` Dockerfile (static build behind nginx, like `packages/webapp/Dockerfile`) and a
   `evenbooks-web` entry in `release-images.yml`.
2. **Compose:** add a `web` service to `docker-compose.prod.yml` and `docker-compose.evenbooks.yml` (watchtower off).
3. **Classic base path:** build classic with Vite `base: '/classic/'` and a `/classic` router basename; check its
   nginx fallback and asset paths.
4. **Routing:** Envoy sends `/classic` to `webapp`, `/api` to `server` and everything else to `web`.
5. **Redirects:** map classic deep links people bookmarked (for example `/invoices/:id/edit`, `/payments-received`,
   `/preferences/*`, `/financial-reports/*`) to the matching web route, or to `/classic/...` where web has none.
6. **Email links:** reset, invite and confirmation links already use `/auth/...` paths that web serves; test each one
   end to end, plus the portal and payment links (`/portal/...`, `/invoice/...`).
7. **Sign-in handoff:** both apps share one origin; decide whether opening `/classic` reuses the web session token or
   asks the user to sign in again, and make the "use the classic app" messages link to `/classic`.
8. **Classic e2e:** point `.github/workflows/e2e.yml` and `screenshots.yml` at the new base path.
9. **Docs:** update `README.md`, `docs/evenbooks/INSTALL.md`, `UPGRADE.md` and `packages/web/README.md` with the new layout, and note
   the switch in the release notes.

## Steps to delete `packages/webapp`

Start only when every row in Remaining gaps is closed or marked out of scope.

1. **Messages:** remove every "use the classic app" text in `packages/web` (security page, two-step pages, error
   messages in `lib/api/errors.ts`) and the `/classic` links from step 7. The landed-cost delete error in
   `packages/web/src/lib/api/errors.ts` must say to remove the allocations "through the API", not "in the classic app".
2. **Routing:** turn `/classic/*` into a redirect to `/` in Envoy, then drop the `webapp` cluster.
3. **Compose and images:** remove the `webapp` service from both compose files, the `webapp` entry in the proxy's
   `depends_on` and the watchtower comment in `docker-compose.prod.yml`, and the `webapp` build and `up` lines in the
   `docker-compose.evenbooks.yml` header comment; remove the `evenbooks-webapp` entry from `release-images.yml`;
   delete `packages/webapp/Dockerfile` and its nginx config with the package.
4. **CI:** delete the classic Playwright job in `e2e.yml` and `screenshots.yml` (or point them at `packages/web`);
   check that `lint.yml`, `typecheck.yml` and `format-check.yml` still pass, since they run across all packages.
5. **e2e suites:** delete the root `e2e/` classic specs and the root `playwright.config.ts` and
   `playwright.screenshots.config.ts`; move any engine coverage they hold (accounts, branches, warehouses, invites)
   into `packages/web/e2e` or server tests first. ☑ Coverage ported (2026-12-15): mapping and new specs in
   [m8-classic-e2e-port.md](m8-classic-e2e-port.md); only the deletion itself is left for this step. Open gap
   found there (follow-up, not a blocker for the deletion): the web app has no in-app "create another company" flow,
   so the classic invite-your-team step after creating a workspace has no counterpart.
6. **Workspace:** delete the folder (`pnpm-workspace.yaml` picks up `packages/*` by glob), remove the root
   `package.json` scripts `dev:webapp`, `build:webapp`, `e2e:webapp` and `screenshot:webapp`, and refresh the lockfile.
   The lerna scopes `@bigcapital/utils`, `@bigcapital/pdf-templates` and `@bigcapital/sdk-ts` stay: other packages
   still use them.
7. **Scripts and hooks:** drop the `packages/webapp` rules from `rebrand.py` (`src/lang`, `index.html`,
   `manifest.json`, `constants/*`); take `webapp` out of the stop list in `scripts/evenbooks/restore.py` (docstring
   and error message); fix the Prettier version comment in `.husky/pre-commit`.
8. **UPSTREAM_DIFF.md:** mark the `packages/webapp` rows as removed and add one row for the package deletion, so
   upstream syncs skip that tree.
9. **Docs:** update `AGENTS.md`, `PLAN.md`, the ADR-0002 note and `KNOWN_ISSUES.md`, and tick the ROADMAP row.
