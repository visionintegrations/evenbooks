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
  **Run live 2026-12-13: 189/189 checks pass** (every C3 check included) on a fresh org against `evenbooks/server:c3`.
- Web (all with vitest tests):
  - `features/reports/catalog.ts`: report keys are the same as the server's `REPORT_TYPES`; QBO names, categories,
    aliases, supported options, plus "Not available yet" rows.
  - `data/engine/reports.ts`: `reportPlan` (key + options -> one engine call), json+table / ob / A2 by-dimension
    mappers, account drills, saved-report CRUD. Reached through `ds().report/savedReports/saveReport/deleteReport`
    (mock in `mocks/reports.ts`).
  - `features/reports/viewer-search.ts`: the customisation lives in the URL search params (validated), with
    defaults and transaction links.
  - `ReportViewerPage` at `/reports/$key`: period / as-of, basis, rows, Customize (customer/vendor, class, location),
    collapse, drill links, print, CSV, Save customization. `ReportRoute`: demo sessions keep the sample P&L
    screen. `ReportsCentrePage`: Standard tab (categories, search, favourites per user+org in local storage) and
    Custom reports tab (open / delete). TopBar report search uses the catalogue.
  - Sales tax: `sales-tax-liability` (category "Sales tax", `saveable: false` because it is not a server
    REPORT_TYPE) reads C2's `GET /api/ob/sales-tax/liability` (PR #21, unmerged; snake_case query keys per its
    design note). A 404 shows a "not available on this server yet" notice. Mock = C2's example JSON. When #21
    merges: check the live shape, and consider adding the key to server REPORT_TYPES so it can be saved (the server
    spec asserts no 'tax' type today).

## Left

1. Live check of the web viewer against a stack (Playwright or by hand): confirm the json+table row ids are numeric
   account ids, so drills appear on the P&L, BS and TB. Also confirm the shapes of the saved-report `options` and
   `created_at`. Re-run the invariants with `slot.py invariants N --worktree <this worktree>`. Slots 1 and 3 carry
   other branches' migrations, so deploy without `--migrate` and use a fresh org.
2. Viewer extras not built yet: Display columns by (customers/vendors/classes as columns from the P&L viewer),
   compare-period toggles inside the viewer (the comparison reports cover it), number format, header/footer
   options, Edit (rename) on Custom reports, and a web Playwright spec for reports.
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
