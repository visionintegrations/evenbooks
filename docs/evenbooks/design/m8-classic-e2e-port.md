# M8 readiness step 5: port classic-only e2e coverage (2026-12-15)

Status: design for branch `ws/m8-classic-e2e-port`. Step 5 of "Steps to delete `packages/webapp`" in
[m8-classic-readiness.md](m8-classic-readiness.md).

## Problem

The root `e2e/` Playwright suite drives the classic app (`packages/webapp`). Step 5 deletes it. Before that, any
behaviour that only those specs check must be checked somewhere else: by `packages/web/e2e` (new web app), by
`packages/web` vitest, or by the server Jest e2e tests (`packages/server/test`). This note maps every classic
spec, then lists what this branch ports.

Rules for the port:

- Port the behaviour, not the classic selectors or layout.
- Features the web app drops on purpose (ADR-0003: warehouses and branches, G30) keep engine coverage in server tests.
- Classic-only UI mechanics (virtualised tables, context menus, tooltips, widget layout) that have no counterpart in
  the web app are dropped with a reason.
- No engine or product code changes. A port that finds a real bug is reported, not fixed here.

## Mapping: candidate specs, case by case

Legend: **covered** (already tested elsewhere), **port: web** (new `packages/web/e2e` test), **port: server** (new
server Jest e2e test), **drop** (no counterpart in the web app, reason given).

| Classic spec / case                                                                       | Mapping                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **accounts**: show the chart                                                              | covered: web `chart-of-accounts.spec.ts`                                                                                                                                                                                                                                                                                                       |
| accounts: required fields of the new-account dialog                                       | covered: web vitest `account-schema.test.ts` (name); port: web (Save with no name) and server (POST without name/type → 400)                                                                                                                                                                                                                   |
| accounts: create                                                                          | covered: web `chart-of-accounts.spec.ts`; server `accounts.e2e-spec.ts`                                                                                                                                                                                                                                                                        |
| accounts: search finds a sub-account with its parents                                     | port: web (search by a grandchild's number and by its name; search by the parent's name lists its sub-accounts; clear restores). The web app lists only the matching accounts, not the parent chain above a match (part dropped on purpose; the full name is kept in data, vitest `accounts.test.ts`)                                          |
| accounts: open and bulk-inactivate a child account                                        | covered in part: web per-row Make inactive (`chart-of-accounts.spec.ts`); port: server (`POST /accounts/bulk-inactivate` hits only the given child). The web app has no bulk select on the chart (QuickBooks has none)                                                                                                                         |
| accounts: edit                                                                            | covered: web `chart-of-accounts.spec.ts`                                                                                                                                                                                                                                                                                                       |
| accounts: delete                                                                          | covered: server `accounts.e2e-spec.ts` (DELETE, bulk delete). The web app makes accounts inactive instead (QuickBooks behaviour)                                                                                                                                                                                                               |
| **branches**: activate the feature                                                        | port: server (fresh company: activate creates one primary branch)                                                                                                                                                                                                                                                                              |
| branches: show the page                                                                   | port: server (list returns the primary branch)                                                                                                                                                                                                                                                                                                 |
| branches: required fields                                                                 | port: server (POST without name → 400)                                                                                                                                                                                                                                                                                                         |
| branches: create / edit / delete                                                          | covered in part: server `branches.e2e-spec.ts` (status codes only); port: server (values round-trip, deleted branch is gone)                                                                                                                                                                                                                   |
| branches: mark as primary                                                                 | port: server (the new branch becomes the only primary)                                                                                                                                                                                                                                                                                         |
| **warehouses**: the same seven cases                                                      | port: server, same as branches (activate, list, required name, create/edit/delete round-trip, mark primary)                                                                                                                                                                                                                                    |
| **workspace-invites**: invite step after "Create workspace", retry only failed            | drop (the step): the web app has no in-app "create another company" flow, so there is no invite step after it (open gap in `m8-classic-readiness.md`). port: web (Manage users invite: a failed request keeps the email and role, the retry sends it once); port: server (`POST /invite/bulk` returns the failed email beside the invited one) |
| workspace-invites: role required, entries kept on failure                                 | port: web (invalid email refused before any request; role defaults to Staff; failure keeps entries). The web dialog takes one address at a time, so a duplicate inside one batch cannot happen; an address already in the company is refused (web `users-roles.spec.ts`)                                                                       |
| **onboarding**: required fields                                                           | covered: web vitest `setup-logic.test.ts` ("setup: required fields"), `SetupCompanyPage.test.tsx`                                                                                                                                                                                                                                              |
| onboarding: success, then the dashboard                                                   | covered: web `get-in.spec.ts` ("sign up → set up company → Home", checks the company name)                                                                                                                                                                                                                                                     |
| **item-categories**: show the page                                                        | port: server (list returns a new category). The web app has no category screen yet (product form shows "Not available yet")                                                                                                                                                                                                                    |
| item-categories: required fields                                                          | port: server (POST without name → 400)                                                                                                                                                                                                                                                                                                         |
| item-categories: create                                                                   | covered: server `item-categories.e2e-spec.ts`                                                                                                                                                                                                                                                                                                  |
| item-categories: edit                                                                     | port: server (PUT renames)                                                                                                                                                                                                                                                                                                                     |
| item-categories: delete                                                                   | covered: server `item-categories.e2e-spec.ts`                                                                                                                                                                                                                                                                                                  |
| item-categories: unique name                                                              | port: server (second POST with the same name → 400)                                                                                                                                                                                                                                                                                            |
| **item-entry-accounts**: item fills the line account (invoice, bill)                      | covered: server `gl-sales.e2e-spec.ts` / `gl-purchases.e2e-spec.ts` (item lines post to the item's accounts); web `item-default-accounts.spec.ts`. The web forms do not show a per-line account (QuickBooks does not)                                                                                                                          |
| **item-entry-stock**: stock tooltip on lines (invoice, bill), zero in red, button spacing | drop: the web forms have no per-line stock tooltip; quantity on hand shows on the Products list (`products.spec.ts`, `inventory-adjustment.spec.ts`)                                                                                                                                                                                           |

Item-category **import** is out of scope here (Ops owns it, G38).

## Mapping: other classic specs (spec level)

| Classic spec                                                                | Mapping                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| api-keys                                                                    | covered: web `api-keys.spec.ts`; server `api-keys`, `ob-api-key-access`                                                                                                                                                                                                                                            |
| authentication (login, register, reset)                                     | covered: web `get-in.spec.ts`, vitest `LoginPage.test.ts`, `SignupPage.test.tsx`, `PasswordReset.test.tsx`; server `auth`                                                                                                                                                                                          |
| balance-sheet, financial-reports                                            | covered: server `balance-sheet` (41 cases), `financial-statements`, `gl-accounting-basis`; web vitest `report-model`, `pnl`                                                                                                                                                                                        |
| number-format                                                               | covered in part: server `financial-statements-pdf` (number format query); web vitest `report-model`. drop: the classic report toolbar options (decimal places, divide by 1000, money format, negative in red) beyond those                                                                                         |
| bank-rules                                                                  | covered: server `bank-rules` (CRUD); web vitest `RulesPage.test.tsx` (list in priority order, create, delete). drop: drag to reorder priority; the web Rules page has no reorder (classic spec already failing, KNOWN_ISSUES)                                                                                      |
| dashboard-cash-flow, dashboard-income-expenses, dashboard-net-profit        | port: server `ob-classic-port-dashboard.e2e-spec.ts` (GET `/dashboard/cash-flow`, `/net-profit`, `/income-and-expenses`: same journals and assertions, including internal transfers left out of cash in/out, comparison-period dates and totals equal to the P&L). The web Home does not call these endpoints yet  |
| cashflow-accounts, dashboard-bank-accounts, dashboard-date-range            | drop: classic dashboard widget UI (bank feed tiles, widget settings, fiscal-year date presets); the web Home is a different screen                                                                                                                                                                                 |
| customers, vendors, estimates, expenses, invoices, items, item-quick-create | covered: web `sales`, `vendors`, `estimates`, `expenses`, `products`, `transactions` specs; server CRUD specs. drop: invoice bulk selection across server pages and sorting, and the return-to-earlier-page after deleting the last invoice on a page (classic table mechanics; the web lists have no bulk select) |
| date-inputs, table-quick-search, sales-tables, dashboard-lists              | drop: classic table and date-picker mechanics (virtualised tables, server pagination, quick search box, copy cells, tax-rate numeric sort, item-category selection after sorting); the web lists are separate screens with their own vitest                                                                        |

## Acceptance criteria

1. Every "port" row above has a passing test on this branch.
2. No root `e2e/` spec, `packages/webapp`, Envoy config, `packages/web/e2e/classic-handoff.spec.ts` or
   `packages/web/e2e/import.spec.ts` is edited.
3. No engine or web product code changes. Server ports that change company-wide settings (activating branches and
   warehouses) run on their own fresh company, never on the shared seeded one.
4. ROADMAP and `m8-classic-readiness.md` step 5 point here; KNOWN_ISSUES notes the web coverage for the two
   failing classic workspace-invites specs.

## Test plan

New files (separate from upstream specs and from Ops' import spec):

- `packages/web/e2e/classic-port-accounts.spec.ts`: required name; three-level hierarchy made through the API, then
  search by number, by name, by the parent's name, and clear.
- `packages/web/e2e/classic-port-invites.spec.ts`: invalid email (no request sent), Staff preselected, a 503 on
  `PATCH /api/invite` keeps email and role, the retry sends one request and the row shows Invited.
- `packages/server/test/ob-classic-port-accounts-invites.e2e-spec.ts`: required account name; bulk-inactivate the
  child only; bulk invite with one new address and one already in the company returns one invited and one failed;
  an entry without a role is refused.
- `packages/server/test/ob-classic-port-branches-warehouses.e2e-spec.ts`: one fresh company; activate, list,
  required name, create/edit/delete round-trip and mark primary, for branches and warehouses.
- `packages/server/test/ob-classic-port-item-categories.e2e-spec.ts`: required name, list, edit, unique name.
- `packages/server/test/ob-classic-port-dashboard.e2e-spec.ts`: the three classic dashboard API specs, on the
  shared company, measured against a baseline.

Runs: web e2e against a test slot with the dev server on :5204 (workers 1). Server specs run in the CI "Server
Tests" Jest e2e job (the local machine was too short of memory for an in-process Nest app); every request and
expected answer in them was first checked by hand against a live slot (2026-12-15).

## Results (2026-12-15)

- Web e2e, slot 2: `classic-port-accounts.spec.ts` and `classic-port-invites.spec.ts`, 2 passed.
- Server e2e: see the PR's CI run.
