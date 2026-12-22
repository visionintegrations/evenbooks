# C3 Standard reports, report centre, drill-down, saved reports

Workstream C3 in `ROADMAP.md` (Milestone 5). Gap rows [R1] standard report set, [R3] drill-down, part of [R2]
(saved customisations only; the custom report builder, scheduling and email stay out).

## Problem

- The engine has 22 `/api/reports/*` endpoints, but several QuickBooks Online (QBO) standards are missing: P&L by
  Customer, P&L Detail, Transaction Detail by Account, Transaction List by Date, A/R and A/P aging **detail**,
  Open Invoices, Unpaid Bills, Collections, Sales by Customer, Expenses by Vendor, Invoice List, Bill Payment List.
- No report cell carries a drill-down, and there is no filtered transaction report by account + period + dimension.
- `packages/web` shows a stub report centre and a sample-data P&L. Nothing can be saved.

## How QBO behaves (UX_PARITY_SPEC §6)

- §6.1/6.2 Reports page: tabs **Standard reports** / **Custom reports** (/ Management reports, skipped). Search box
  "Search reports". Collapsible categories (own wording, rule 12): Favorites, Financial statements, Receivables, Sales,
  Payables, Expenses and purchases, Sales tax (C2's), Employees, Ledgers and accountant tools. A star toggles a favourite.
- §6.3 Viewer: header bar (Report period presets with From/To, Display columns by, Show non-zero or active only,
  Compare another period, Accounting method, Run report), toolbar (Collapse, Sort, Print, Export), and the
  Customize drawer (General / Rows/Columns / Filter / Header/Footer).
- Drill-down: every amount is a link to the transactions behind it with the same period, basis and filters; a row
  of a detail report opens the transaction; Back returns to the report with its settings.
- Save customization: name (+ group, sharing). Saved reports are listed on **Custom reports** (Name, Created by,
  Date range, Action: Edit / Delete).

## Design

### Engine module `packages/server/src/modules/ob/Reports/` (all reads, plus saved-report CRUD)

One ledger reader feeds every new ledger report, so drill-down totals equal summary cells by construction:

`LedgerRowsReader.read(filter)` returns ledger rows (`accounts_transactions`) for a date range, basis
(`filterByBasis`, same as the P&L), account ids (optionally with sub-accounts), transaction types and the A2
Class/Location filter (applied with `withReportDimensionFilter`, the same hook every engine report uses). Each row
is enriched with:

- **Transaction contact.** Income lines of an invoice have no contact, only its A/R line does. The reader looks up
  the contact of each transaction (`reference_type`, `reference_id`): the first ledger row of that transaction
  with a contact, else the expense payee (`expenses_transactions.payee_id`). This lookup ignores the dimension
  filter (the A/R row may not carry a line's class). The contact's name and kind (customer/vendor) come from
  `contacts`.
- Account name, type, normal balance and parent.

Money is summed as BigInt **thousandths** (the ledger is DECIMAL(13,3)) and only converted to a JSON number with
two decimals at the edge (`money.ts`). No float addition.

### Endpoints (all `GET` unless noted; `/api/ob/reports/*`, permission `Report` + matching engine report action)

| Path                     | Query                                                                                                                                                                                                                                                                                            | QBO reports served                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transactions`           | `from_date`, `to_date`, `basis`, `account_ids[]`, `include_subaccounts`, `account_scope` (`pnl` / `balance_sheet` / all), `contact_ids[]`, `contact_kind`, `transaction_types[]`, `group_by` (`account` / `contact` / `none`), `layout` (`lines` / `transactions`), `opening_balance`, A2 params | Transaction Detail by Account, P&L Detail, Balance Sheet Detail, Transaction List by Date, Transaction List by Customer/Vendor, Sales by Customer Detail, every drill-down |
| `profit-loss-by-contact` | `contact_kind` (`customer` / `vendor`), `from_date`, `to_date`, `basis`, A2 params                                                                                                                                                                                                               | P&L by Customer (and "columns by vendor")                                                                                                                                  |
| `contact-summary`        | `kind` (`sales_by_customer`, `expenses_by_vendor`), period, basis, A2 params                                                                                                                                                                                                                     | Sales by Customer Summary, Income by Customer Summary, Expenses by Vendor Summary                                                                                          |
| `open-documents`         | `type` (`invoice` / `bill`), `as_date`, `overdue_only`, `contact_ids[]`, A2 params                                                                                                                                                                                                               | Open Invoices, A/R Aging Detail, Collections Report, Unpaid Bills, A/P Aging Detail                                                                                        |
| `document-list`          | `type` (`invoice` / `bill_payment`), period, `contact_ids[]`                                                                                                                                                                                                                                     | Invoice List, Bill Payment List                                                                                                                                            |
| `saved-reports` (CRUD)   | `GET` list, `POST {name, report_type, options}`, `PUT /:id`, `DELETE /:id`                                                                                                                                                                                                                       | Custom reports tab                                                                                                                                                         |

Response shape for the report endpoints (snake_case on the wire): `{ title, query, columns: [{key, label, type}],
rows: [{id, row_type, cells: {key: value}, drill?, link?, children?}], totals }`. `row_type` is `section`, `data`,
`total` or `grand_total`. `link = {reference_type, reference_id}` opens the source transaction. `drill` is the
query of the `transactions` report that lists the rows behind a cell (`account_ids`, dates, basis, contact,
dimension), so the web never re-derives it.

Errors: `400 REPORT_TYPE_UNKNOWN`, `400 SAVED_REPORT_NAME_REQUIRED`, `400 SAVED_REPORT_NAME_TAKEN`,
`404 SAVED_REPORT_NOT_FOUND`, plus A2's `TRACKING_OPTION_NOT_FOUND`.

### Rules

- **P&L by Customer.** Columns: every customer with P&L activity in the period (by transaction contact), then
  **Not specified** (no contact, or a vendor), then **Total**. Rows mirror the engine P&L: Income, Cost of Goods
  Sold, Gross Profit, Expenses, Net Operating Income, Other Income, Other Expenses, Net Other Income, Net Income;
  a parent account's row includes its sub-accounts (A3). Credit-normal accounts show credit − debit, debit-normal
  debit − credit. Columns add up to Total on every row, and Total equals the engine P&L.
- **Transaction detail (layout `lines`).** One row per ledger line: Date, Transaction type, No., Name, Memo,
  Account, Split (the other account, or "-Split-"), Amount (signed by the account's normal balance), Balance
  (running, per group). Grouped by account, an account's total equals its P&L / trial balance amount for the same
  filter. `opening_balance=true` (Balance Sheet Detail) adds a Beginning Balance row per account from the rows
  before `from_date`, so the account total is the closing balance on the Balance Sheet.
- **Transaction list (layout `transactions`).** One row per transaction: Amount = the transaction's total debits
  (= credits); Account = the line that carries the whole amount (A/R on an invoice, the bank on an expense), Split
  = the other side.
- **Open documents.** The same engine query modifiers as the A/R and A/P aging summaries (`dueInvoicesFromDate` +
  `overdueInvoicesFromDate`; bills likewise), so the open-balance total equals the invoice (bill) part of the aging
  summary. The aging summary also counts open credits and journal lines, so its total is the A/R (A/P) account balance;
  these document reports list invoices and bills only. Columns: Date, Transaction type, No., Name, Due date, Past due (days), Amount, Open balance;
  aging bucket (Current, 1-30, 31-60, 61-90, 91 and over) per row. Collections = overdue only, grouped by customer.
- **Contact summary.** Sales by Customer = income + other income accounts by transaction customer; Expenses by
  Vendor = cost of goods sold + expense + other expense accounts by transaction vendor; a "Not specified" row keeps
  the total equal to the P&L section total.
- **Saved reports.** Table `ob_saved_reports` (id, name ≤ 100 unique per organization, report_type from the
  catalogue, options JSON ≤ 16 KB, created_by user id, timestamps). The options are the web's customisation
  (period preset or dates, basis, columns, filters, header/footer). Hard delete is fine: no accounting data.

### Permissions and sharing

- Report endpoints use the engine's Report abilities: `transactions` = General ledger; `profit-loss-by-contact` and
  `contact-summary` = Profit and loss; `open-documents` by `type` (invoice = A/R aging summary, bill = A/P aging
  summary); `document-list` by `type` (invoice = customers transactions, bill_payment = vendors transactions). The
  type-dependent checks run in the handler (403 otherwise).
- Saved reports are **shared org-wide for reading** (QBO's "Share with: All"): anyone with the Profit and loss
  report ability can list and open them. Create, edit and delete need the new Report ability
  `manage-saved-reports` ("Save custom reports" in the role editor; admins have it through `manage all`). Edit and
  delete are further limited to the **creator** (`created_by` = the signed-in user) or an **admin** (403 otherwise).
  Per-user private reports and named-user sharing are a follow-up.

### Accounting entries

None. Reports only read the ledger. Worked tie-out example (invariants seed): invoices 1,935.30 to Smith Wedding,
bill 312.50 from Tent Supply Co, expense 333.33 (no payee):

| Row        | Smith Wedding | Not specified | Total    |
| ---------- | ------------- | ------------- | -------- |
| Income     | 1,935.30      | 0.00          | 1,935.30 |
| COGS       | 0.00          | 312.50        | 312.50   |
| Expenses   | 0.00          | 333.33        | 333.33   |
| Net Income | 1,935.30      | −645.83       | 1,289.47 |

Transaction Detail by Account for Rent in the period lists the expense line 333.33 = the P&L Rent cell.

### Web (`packages/web`)

- `features/reports/catalog.ts`: every report (key, QBO long-form name, category, aliases for search, source
  endpoint, which customise options apply). Report centre: Standard tab with collapsible categories, search over
  names and aliases, favourite stars (per user and company in local storage; defaults Balance Sheet, Profit and
  Loss, A/R aging summary), "Not available yet" rows for reports outside this slice; Custom reports tab from the
  engine's saved reports (Name, Report, Date range, Created, Edit / Delete).
- One viewer route `/reports/$key` whose search params hold the customisation, so a drill-down is a link to
  `/reports/transaction-detail-by-account?...` and Back restores the previous report. Upstream reports are read
  with `accept: application/json+table` and mapped to the same row model; account rows of P&L, Balance Sheet and
  Trial Balance get a drill-down built from the row id.
- Customise panel: period presets (QBO list, computed from today and the fiscal year start), accounting method,
  Display columns by (Total, Months, Quarters, Years, Customers, Vendors, Classes, Locations; each maps to an
  endpoint), compare (previous period / previous year with $ and % change, % of income), filters (account,
  customer, vendor, product, class, location; the ones the report supports), rows (active / all / non-zero),
  number format and negative numbers, header/footer (company name, title, period, prepared, basis, custom header
  and footer text). Export CSV (client-side from the shown rows, RFC 4180 quoting, formula-injection guard) and a
  print view (`@media print` hides the shell).
- Detail rows open the transaction where the web has a screen (invoice, bill, expense); other types show the type.
- Demo sessions keep the sample P&L and show "Sample data" for other reports.

## Edge cases

- Multi-currency: ledger amounts are already in base currency (the engine posts `*Local`).
- A transaction with no contact (expense without payee, journal) goes to Not specified.
- Cash basis: the reader uses `filterByBasis` like the engine, so cash rows (payment-time income) are attributed
  through the payment's contact.
- Class filter on P&L by Customer: lines are filtered by class, contacts still come from the whole transaction.
- Saved report with a report type the catalogue no longer has: rejected on save; listed but not runnable.
- Large ledgers: the reader is one ledger query plus two lookups; the transactions report pages nothing yet
  (gap: limit 10,000 lines with a notice).

## Test plan

- Jest (pure): money milli maths and rounding; P&L column projection (sub-accounts, equations, columns sum to
  total); transaction detail grouping, running balance, split label, opening balance; transaction-level list;
  aging buckets and open-document totals; contact summary not-specified row; saved-report validation.
- Vitest (web): catalogue search and categories, favourites, period presets, drill link builder, json+table mapper,
  CSV quoting, engine source wire shapes.
- Invariants (section `C3 reports tie-out`): TB debits = credits (accrual and cash); BS assets = L + E (both
  bases); P&L net income = change in current-year earnings on the BS; A/R aging total = A/R ledger = customer
  balance summary = open invoices less open credits; same for A/P; P&L by Customer / Class / Location columns sum to total and total
  = P&L; drill-down transactions total = P&L / BS cell; Sales by Customer = P&L income; saved report round-trip.

## Upstream files touched

`App.module.ts` (register `ObReportsModule`); `Roles/AbilitySchema.ts` and `i18n/en/ability.json` (the
`manage-saved-reports` Report ability and its label).

## Out of scope (listed for the reviewer)

Management reports, custom report builder, scheduling and email, report groups and sharing, audit log report,
budget reports (engine has budget-vs-actual), 1099 reports, sales tax reports (C2), purchase orders, time and
employees, estimates reports, contact/product/terms lists, realized/unrealized gains, reconciliation reports in
the centre, Balance Sheet by Class/Location columns, XLSX/PDF export of the new reports (CSV only).
