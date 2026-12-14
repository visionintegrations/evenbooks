# C3 reports: handover (work in progress)

E2E: `WEB_BASE_URL=http://127.0.0.1:<vite port> pnpm --filter @evenbooks/web e2e e2e/reports.spec.ts` with the engine
behind the vite proxy (`EVENBOOKS_API_URL`). Set `PW_CHROMIUM_PATH` if the bundled Chromium is not installed.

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

## Done in session 2 (2026-12-13)

- Live check on a stack (engine `c3`, web dev server): Playwright spec `packages/web/e2e/reports.spec.ts` passes.
  P&L, Balance Sheet and Trial Balance account rows drill to the transaction report (row ids are numeric
  account ids); the Class filter changes the totals; a saved report keeps period, dates and class filter and reopens
  from Custom reports. The saved-report wire shape is snake_case **including nested option keys**
  (`options.class_ids`, `created_at` ISO); the web camelises it back, so the UI round-trips.
- Engine gaps fixed (tests in `ob/Reports/ObReports.service.spec.ts`): Invoice List and Bill Payment List honour
  Class/Location (a document matches when any of its ledger lines does); transaction detail with a customer/vendor
  filter now shows beginning balances, summed from that contact's earlier lines; a report cut at 10,000 lines
  returns `truncated: {shown, total}` and the viewer shows a warning above the table (pagination not built).
- Invariants added to the C3 section: Invoice List by class, Bill Payment List by location, vendor-filtered A/P
  beginning balance + period == all-history balance. The section now pays 1.00 of an open bill (the books had no bill
  payment). **Run live 2026-12-13 on engine `c3b`: 192/192 pass.** An earlier run had one A6 failure (one 503 in a
  burst of 20 parallel upserts while the stack was busy), which is load, not C3.
- Rule 12 sweep: category headings, rows option, comparison and number-format labels, the save button
  ("Save as custom report") and the search placeholder are reworded; report and field names unchanged.
- Display columns by: viewer select on Profit and Loss (total, months, quarters, years, customers, classes,
  locations) and Balance Sheet (total, months, quarters, years). Date columns use the engine's `date_periods`;
  customers/classes/locations reuse the P&L by Customer / by Class / by Location plans. Saved in the URL/options as
  `columns`.

## Left

1. Viewer extras not built: compare-to previous period/year toggles inside the viewer (the comparison reports
   cover it), number format and header/footer options in the generic viewer, Edit (rename) on Custom reports
   (the server PUT exists; only the UI is missing).
2. Date-column drills link only the total column (per-period drill dates not built).
3. Transaction report pagination (today: flagged truncation at 10,000 lines).
4. Out of scope items in the design note.

## Gotchas

- The wire is snake_case and the web `camelize`s responses, so report cell keys become camelCase; column keys
  (values) must be camelised the same way (`mapObReport` does this).
- Invoice income lines carry no contact; the reader attributes each line to its transaction's contact (first
  contact on the transaction, else the expense payee), without the dimension filter.
- The engine aging counts open invoices only; the A/R ledger also nets unapplied payments and open credit memos.
- `/ob/reports/*` URLs are not "report requests" for the A2 hook, so the reader sets the filter explicitly
  (`withReportDimensionFilter`).
