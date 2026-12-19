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
  `manage-saved-reports` (upstream `AbilitySchema.ts` + `i18n/en/ability.json`, noted in the commit message), and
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

## Done in session 3 (2026-12-13): PR #22 review fixes

- OpenAPI: `shared/sdk-ts/openapi.json` + `src/schema.ts` regenerated (clean regeneration, only the 7 C3 paths added).
  The C1 branch regenerates the same files, so expect a conflict there: resolve by regenerating after the merge.
- Line contacts (`ob/Reports/lineContacts.ts`, spec): each ledger line keeps its own `contactId`; the transaction's
  contact is only the fallback. Invariants: a journal entry with customer A's A/R and vendor B's A/P puts B's A/P on
  B; a deposit covering two customers nets each customer's Undeposited Funds to zero.
- Filters now sent: A/R and A/P aging summaries pass Class/Location (invariant: aging summary by class == Open
  Invoices by class); P&L "Display columns by" classes/locations keeps the other dimension filter (the A2 endpoint
  has no rows option, the viewer's client-side rows filter applies), by customers sends `showRows`; Invoice List and
  Bill Payment List offer Class/Location.
- Customer / Vendor Balance Detail: built from the A/R / A/P ledger lines per contact (`/ob/reports/transactions`,
  `accountTypes`, `contactKind`, `groupBy=contact`, all dates through the as-of date, accrual), so the total is the
  contact's balance and ties to the Balance Summary. The old "A/R ledger = open invoices - credits - unapplied"
  identity check stays; new invariant: Detail total == Summary total (A/R and A/P, before and after the journal entry
  and prepayments). Their Class/Location options were removed (the Summary has none, so a filtered detail could not
  tie out). It lists every A/R or A/P line, not only open items as QBO does (follow-up below).
- Drill-down view: period and basis controls and Customize are hidden/disabled (the drill query runs as-is); title,
  print and CSV header show the drill's own period and basis (`drillHeader`, "All dates through <date>" for a balance
  sheet drill). The e2e spec asserts this.
- A5 bank deposits: each Undeposited Funds credit line now posts on its received-from customer
  (`buildBankDepositEntries`, spec), so a deposit splits per customer. Deposits posted before this keep their rows.
- **Live run 2026-12-13, image `c3c` (all fixes except the deposit contact), slot 2, fresh org: 198/199 pass.** The
  one failure was the new multi-customer deposit check (nets 11/22), which led to the A5 deposit fix above (unit tested,
  jest 74/74). Rebuilding the image with that fix (`c3d`) was stopped when the PC ran low on memory, so **next step:
  build `c3d`, run `slot.py invariants N --worktree ...` and the reports Playwright e2e** (the e2e was not rerun this
  session; it now also asserts the drill header). Server jest (Reports + BankDeposits), web typecheck, lint and the
  reports vitest (49 tests) pass.
- Deposit fixes (commit `e5f555ef6`, tests in `ob/BankDeposits/BankDeposits.utils.spec.ts`): create rejects a line
  whose received-from id is not a customer of the org with `DEPOSIT_LINE_CONTACT_INVALID` (400) instead of a 500 from
  the contact-balance writer; void reverses the deposit's stored ledger rows (contact included) instead of rebuilding
  them from the lines, so older contact-less deposits reverse exactly what they posted; the reports give `BankDeposit`
  rows no fallback customer, so the bank debit and cash-back lines stay contact-less.
- Nits: Bill Payment List multiplies amount x exchange rate in BigInt (`milliTimesRate`); the sample P&L sums cents
  as BigInt.

## Follow-ups (from the PR #22 review)

- Fixed (`fix/c3-report-db-limit`): the transaction report's 10,000-line cap now runs in the database. The ledger
  query sorts by date, type, transaction, line index and id with `LIMIT cap + 1`; a COUNT with the same filters
  (only when there are more) gives the total, and contacts and Split lines load for the shown lines only. Still
  in memory: a customer/vendor filter (the contact is attributed per transaction in code) reads the period before
  the cap. Paging is not built.
- Customer / Vendor Balance Detail: show open items only (open invoices, open credit memos, unapplied payments),
  with the ledger total still tying to the Summary.

## Rebase notes

- Team Sales PR #24 (year-end close) will probably merge first. It adds `use-report-periods.ts`, a
  `withFiscalPresets` helper in `pnl.ts`, a hook that replaces PERIODS in `ProfitAndLossPage.tsx` and
  `CustomizePanel.tsx`, `ds().fiscalYear()`, and an engine hook in BalanceSheetRepository that rolls year-end net
  income into Retained Earnings. On rebase: `periods.ts` reads the company start month from `ds().fiscalYear()` and
  their helper is dropped; rerun the C3 balance-sheet and trial-balance tie-out invariants against the rollover.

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
- Invoice income lines carry no contact; the reader keeps a line's own contact, else uses its transaction's contact (first
  contact on the transaction, else the expense payee), without the dimension filter.
- The engine aging counts open invoices only; the A/R ledger also nets unapplied payments and open credit memos.
- `/ob/reports/*` URLs are not "report requests" for the A2 hook, so the reader sets the filter explicitly
  (`withReportDimensionFilter`).
