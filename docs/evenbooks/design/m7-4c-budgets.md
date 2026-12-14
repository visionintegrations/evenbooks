# M7.4c Budgets UI (engine extension + web)

Full design: `m7-item4.md` (slice 4c and the Decisions section) in the Ops design drafts. This note records what was
built and where it differs.

## Problem

A switching user expects Gear → Budgeting: a list of budgets, an **Add budget** flow (name, fiscal year, interval,
pre-fill, subdivide by class / location / customer), a month grid, and the **Budget overview** and **Budget vs.
actuals** reports. Upstream has budgets with one monthly total per account, no subdivision, and a Budget vs Actual
report without class/location/customer columns.

## Data model (tenant migration `20261223120000_ob_budgets`)

- `ob_budget_settings` (`budget_id` FK cascade, unique; `interval` month/quarter/year; `subdivide_by`
  none/class/location/customer; `fiscal_year` = calendar year in which the fiscal year starts).
- `ob_budget_lines` (`budget_id` FK cascade, `account_id`, `month` first day, `subdivision_id`, `amount`
  DECIMAL(13,3)); unique (budget, account, month, subdivision). **Difference from the draft:** `subdivision_id` is
  `NOT NULL DEFAULT 0` (0 = not subdivided) because MySQL unique keys treat NULLs as distinct; the API shows 0 as
  `null`. Class/location subdivisions are tracking option ids (A2); customer subdivisions are contact ids.
- Lines are always monthly. A quarter or year amount is split evenly to cents, remainder in the last month (Q5).
- Upstream `budget_entries` of the budget are rewritten in the same transaction as Σ lines per account and month
  (AR5). Budgets made in the classic app (no settings row) are not listed and are refused with
  `BUDGET_NOT_EVENBOOKS`.

## API (`modules/ob/Budgets`, guarded by `BudgetsFeatureGuard` and `AbilitySubject.Budget`)

`GET/POST /api/ob/budgets`, `GET/PUT/DELETE /api/ob/budgets/:id`, `POST /:id/copy`, `GET/PUT /:id/grid`
(≤ 5,000 cells; period amounts), `POST /api/ob/budgets/prefill` (preview; `POST /budgets` takes `prefill_year`).
Reports `GET /api/ob/reports/budget-overview` and `/budget-vs-actuals` (`budget_id`, `columns` =
total|months|quarters|subdivision, `basis`, optional `from_date`/`to_date` clamped to the budget year) also need
the `budget-vs-actual` report ability. Errors: `BUDGET_SUBDIVISION_LOCKED`, `BUDGET_ACCOUNT_NOT_PNL`,
`BUDGET_PERIOD_INVALID`, `BUDGET_CELL_DUPLICATE`, `BUDGET_TOO_MANY_CELLS`, `BUDGET_AMOUNT_INVALID`,
`BUDGET_SUBDIVISION_INVALID`, `BUDGET_NOT_FOUND`.

The header is written directly (the upstream `BudgetsApplication` is not exported by its module, and wrapping it
would split the header and the lines across two transactions). Delete removes lines, entries, settings and the
budget in one transaction; budgets never post, so this is a real delete.

## Permissions and accepted risks (security review, 2026-12-14)

- Pre-fill reads P&L actuals: `POST /ob/budgets` with `prefill_year` needs the `read-profit-loss` report ability as
  well as Budget Create (403 otherwise); `POST /ob/budgets/prefill` needs both on the route.
- Copy needs Budget View and Create.
- A budget subdivided by customer (create, edit to customer, copy, grid read/save, pre-fill by customer, both
  reports) needs Customer View, because the grid lists customer names and per-customer amounts. Gates are in
  `budgetAccess.ts` (unit-tested). The web hides the choices the role lacks.
- **Accepted risk:** class and location subdivisions are not gated beyond Budget View. Their names are company
  setup data that any user who can enter a transaction already sees in the line pickers, and there are no vendor
  subdivisions.
- **Accepted risk:** the budget reports show actuals to anyone with Budget View and the `budget-vs-actual` report
  ability, without the P&L ability, as the upstream Budget vs Actual report already does.

## Accounting

Budgets never write `accounts_transactions` (AR1). Actuals come from the C3 `LedgerRowsReader` with the P&L's
filters: class/location columns use the A2 report filter (one read per option, then Not specified), customer columns
use the transaction contact as P&L by Customer does. Example: Q1 budget 1,000.00 on COGS → 333.33 / 333.33 / 333.34
in lines and in `budget_entries`; a 120.00 expense against a 100.00 budget shows Over budget 20.00, 120.00 %.

## Tests

Jest: `budgetMath.spec.ts` (split + remainder, parsing, periods, cells → lines, roll-up, subdivision lock),
`budgetReport.spec.ts` (overview, BvA columns, percent, hidden rows). Server e2e `test/ob-budgets.e2e-spec.ts`.
Invariants section "Ops M7.4c" (`m74c_budget_non_posting`, `m74c_budget_rollup_matches_entries`,
`m74c_bva_actual_equals_pnl`, `m74c_upstream_bva_agrees`, plus lock/refusal/copy/overview checks). Web: vitest for the
grid model and Playwright `e2e/budgets.spec.ts`.

## Upstream files

`modules/App/App.module.ts` only.
