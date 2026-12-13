# C3 reports: handover (work in progress)

Branch `ws/c3-reports`. Design note: `docs/evenbooks/design/c3-reports.md`. ROADMAP C3 row is **not** ticked.

## Done

- Engine module `packages/server/src/modules/ob/Reports/` (registered in `App.module.ts`):
  `GET /api/ob/reports/transactions` (transaction detail/list by account/contact/date, Split, running and beginning
  balances; drill-down target), `profit-loss-by-contact`, `contact-summary`, `open-documents`, `document-list`,
  and `/api/ob/saved-reports` CRUD (migration `20261216120000_ob_saved_reports`). Money summed as BigInt thousandths.
- Security review fixes (both done, with tests): `open-documents` / `document-list` check the A/R vs A/P
  (customers vs vendors) report ability by `type`; saved-report create/edit/delete need the new Report ability
  `manage-saved-reports` (upstream `AbilitySchema.ts` + `i18n/en/ability.json`, logged in UPSTREAM_DIFF), and
  edit/delete only by the creator or an admin. Saved reports are readable org-wide (documented).
- 9 Jest suites in `ob/Reports` (pure builders, permissions, ownership): all pass; server typecheck and eslint clean.
- Invariants: section `# ---- C3 reports tie-out (Team Banking) ----` in `scripts/evenbooks/accounting_invariants.py`
  (TB/BS both bases, P&L vs BS earnings change, drill-down = every P&L and BS cell, P&L by Customer/Class/Location
  columns = total = P&L, Sales by Customer / Expenses by Vendor = P&L sections, open invoices = aging, A/R ledger =
  open invoices - credit memos - unapplied payments, A/P likewise, saved-report round trip).
  **Not yet run live**: expect a fix pass on response shapes (cell key casing, `totals` keys, list envelopes of
  `/credit-notes`, `/vendor-credits`, `/customers`).
- Web: `packages/web/src/features/reports/periods.ts` (QBO period presets, tested) and `report-model.ts` (row
  model, json+table and ob mappers, CSV, row filter; untested).

## Left

1. Live verification: `git archive HEAD | docker build -f packages/server/Dockerfile -t evenbooks/server:c3 -`,
   then `slot.py acquire` / `deploy $S c3 --migrate` / `invariants $S` / restore `dev` / `release`. Fix the C3
   invariants until they pass (no slot was used yet).
2. Web (per design note "Web"): `catalog.ts` (report keys = server `REPORT_TYPES`), report centre rewrite
   (categories, search, favourites, Custom reports tab), generic viewer route `/reports/$key` with options in the
   search params, Customize panel, drill links, CSV/print, DataSource + engine/mock sources, tests for
   `report-model.ts`; replace `ProfitAndLossPage`/old `CustomizePanel`; update TopBar report links.
3. Gaps listed in the design note "Out of scope" plus: document-list ignores Class/Location; transactions report
   caps at 10,000 lines; opening balances are skipped when a contact filter is set.

## Gotchas

- The wire is snake_case and the web `camelize`s responses, so report cell keys become camelCase; column keys
  (values) must be camelised the same way (`mapObReport` does this).
- Invoice income lines carry no contact; the reader attributes each line to its transaction's contact (first
  contact on the transaction, else the expense payee), without the dimension filter.
- The engine aging counts open invoices only; the A/R ledger also nets unapplied payments and open credit memos.
- `/ob/reports/*` URLs are not "report requests" for the A2 hook, so the reader sets the filter explicitly
  (`withReportDimensionFilter`).
