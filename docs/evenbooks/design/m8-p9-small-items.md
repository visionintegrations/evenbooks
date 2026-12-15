# M8 P9 "Small items and placeholder clean-up" (G21, G22, G24, G26 to G29)

Owner: Core. Parent: [m8-web-parity.md](m8-web-parity.md) (rows G21, G22, G24, G26 to G29, the "Remaining
placeholders" table, slice P9). Status: P9a, P9b part 1 (G24 switch company, G27 account numbers, G29 journal
templates) and P9b part 2 (G22 bad-debt write-off) implemented.

Today the Gear menu and sidebar still lead to placeholder pages: Tags, Export data, Audit log, All lists, Feedback,
Privacy, Switch company, Sales Overview, plus four entries the parity audit ruled out of scope for 1.0 (Receipts, My
accountant, Bookmarks, All apps). P9 replaces each one with a real page or takes it out of the menu, and closes the
small gaps G21 to G29 that are not covered by another slice.

**P9 ships in two PRs.**

- **P9a, web only (this branch, `ws/m8-p9a-placeholders`):** Audit log (G28), classes and locations (G26), list
  export (G21), Sales Overview, All lists, Feedback, Privacy, and the menu clean-up. Every engine endpoint it needs
  already exists.
- **P9b (later PR):** bad-debt write-off (G22), switching company (G24), the G27 settings and the G29 journal
  templates.

## Engine findings (read from the server code)

1. **Audit log (G28): the web app has no audit log screen.** The parity row says "available as a report", but the
   web report catalog lists Audit Log as "Not available yet" (`features/reports/catalog.ts`). The engine side is
   complete: `EE/AuditLogs/AuditLogs.controller.ts` serves `GET /api/audit-logs` (`page`, `page_size` up to 100,
   `subject[]`, `action[]`, `user_id`, `from`, `to`; rows carry user name and email, action, subject, subject id,
   summary, metadata, ip, created at) and `GET /api/audit-logs/filter-options` (distinct subjects and actions, each
   `{key, label}`). Both need `AuditLog:View`. So P9a builds a report page; no engine change.
2. **Classes and locations (G26):** `ob/Dimensions/Dimensions.controller.ts` serves, for each of `ob/classes` and
   `ob/locations`: `GET` (`include_inactive=true` adds inactive rows), `POST {name}` and `PUT /:id {name?, active?}`.
   There is no `DELETE`, which matches the "deactivate, never delete" rule for anything a posted line may carry.
   POST and PUT need `Preferences:Mutate`. Errors: `DIMENSION_OPTION_NAME_INVALID`, `DIMENSION_OPTION_NAME_EXISTS`,
   `DIMENSION_OPTION_NOT_FOUND`, and `CLASS_TRACKING_OFF` / `LOCATION_TRACKING_OFF` when tracking is off (every
   call, GET included). No engine change.
3. **Export (G21):** upstream `GET /api/export?resource=<name>` with `Accept: application/csv` or
   `application/xlsx` returns the file. Resource names are singularised and PascalCased by the engine, so
   `customers`, `vendors`, `items`, `accounts`, `sale-invoices`, `sale-receipts`, `sale-estimates`,
   `payments-received`, `credit-notes`, `bills`, `bill-payments`, `expenses`, `vendor-credits` and
   `manual-journals` all resolve (each model has `@ExportableService` and `exportable: true` meta). PR #85 already
   escapes formula characters in CSV cells. P9a builds the screen only.
   Export relies on the engine's per-resource View permissions (added by the route-permission work); the web hides
   export for lists the role can't view.
4. **Bad-debt write-off (G22, P9b):** `POST /api/sale-invoices/:id/writeoff {expense_account_id, date?, reason?}`
   and `POST /api/sale-invoices/:id/cancel-writeoff`, both `SaleInvoice:Writeoff`. GL entries come from
   `commands/writeoff/SaleInvoiceWriteoffGL.ts` (debit the chosen expense account, credit Accounts Receivable, for
   the invoice's open balance). P9b must check that the write-off date respects the closing date (BooksClosing)
   and add an invariant check; if either is missing, that is the P9b engine work.
   **Done (P9b part 2):** the closing date was already enforced (engine `SalesTransactionLockingGuardSubscriber` on
   the write-off date, and on the write-off date again when cancelling). `ob/BadDebt` adds the missing checks: the
   invoice must be posted (`WRITEOFF_INVOICE_NOT_DELIVERED`) with an open balance (`WRITEOFF_NO_OPEN_BALANCE`), the
   date can't be before the invoice date (`WRITEOFF_DATE_BEFORE_INVOICE`), and the account must exist, be active and
   be an expense-root account (`WRITEOFF_ACCOUNT_NOT_FOUND` / `_INACTIVE` / `_NOT_EXPENSE`). The reason is
   optional and kept in the audit log with the amount, date and account. The write-off GL handler no longer
   swallows errors. Cancelling keeps the rows and posts a same-date reversal (C1u, #108).
   **Money precision (P9b follow-up):** the write-off GL lines and the `writtenoff` audit `amountLocal` both come
   from `ob/Fx/fx-writeoff.ts` `writeoffHomeAmount`, built only on the `fx-money` helpers: at rate 1 the amount
   itself (to the milli); for a foreign rate on a 2-decimal home currency `homeCents` (exact BigInt, half away from
   zero). The old float product went through the ledger guard's 6-decimal read before the 2-decimal rounding, so
   100.00 x 1.234449995 = 123.4449995 posted 123.45 instead of 123.44 while the audit log said 123.44. The exact
   amount is also what the FX settlement assumes a write-off took off A/R.
   **Follow-ups (known gaps):** (1) a foreign rate on a 3-decimal home currency (KWD, BHD) has no exact helper:
   `homeCents`/`homeCentsAllocation` work in cents. There the GL keeps the float product (the guard rounds it to
   3 decimals) and the audit log keeps 2 decimals, so the two can differ by under half a fils; the API field
   `writtenoff_amount_local` also reads 2 decimals there. Needs an exact home-units product helper in `fx-money`
   (Team Sales). (2) The invoice's own GL lines are still float products (`totalLocal`). An unpaid invoice whose
   total x rate falls on a rounding edge used to clear to zero on write-off (two float errors cancelled); it now
   leaves one minor unit on A/R (foreign). A paid one already left it before. Root fix: post the invoice's own A/R
   line as `homeCents(total, rate)`, with the income lines split by `homeCentsAllocation`. Team Sales owns it
   (invoice/bill GL).
5. **Switch company (G24, P9b):** `GET /api/workspaces` lists the user's companies (tenant-agnostic route). The
   tenancy guard accepts any `organization-id` the user is a member of (`TenancyGlobal.guard.ts`, `user_tenants`
   lookup), so switching is only a session change in the web app. No engine change. The top-bar company switcher
   reads the sample organizations (`q.organizations()` uses `mockApi`) even for engine sessions today; P9a fixes
   the name it shows (section 7) and P9b adds switching.
6. **Accountant preferences (G27, P9b):** upstream settings `accounts.account_code_required` and
   `accounts.account_code_unique` (`AccountsSettings.service.ts`) back the Settings row "Enable account numbers",
   which is shown as not available. `PUT /api/settings` already saves other groups from the web app.
7. **Journal templates (G29, P9b):** `ob/recurring-transactions` already accepts `journal_entry` templates,
   including `schedule_type: 'unscheduled'`, and refuses an unbalanced one (`RECURRING_JOURNAL_UNBALANCED`).
   `POST /:id/use` creates the journal entry. The web app can't create one: the journal entry form has no
   Make recurring button and `RecurringSource` has no journal variant. Upstream `manual-journal-templates` is not
   used (one template system, not two).

## P9a: what the user sees

### 1. Audit log (G28)

- Gear → Tools → **Audit log** opens `/reports/audit-log`. The Reports page lists Audit Log as available (catalog
  `available: true`, `saveable: false`) under "Ledgers and accountant tools". `/audit-log` (the old Gear target)
  redirects there.
- `ReportRoute` sends the key to a new `AuditLogReportPage` (same pattern as the mileage and 1099 reports).
- Filters: date range (default: from 29 days ago with no end date, so today's events always show), user (company members from `GET /api/users`), event type
  (`filter-options` subjects) and action. A table shows Date and time, User, Event (action + subject label), Name
  (the row summary) and a details toggle for metadata. 20 rows per page with Previous / Next and "Showing a-b of n".
- No `AuditLog:View`: the page shows a plain "Your role can't view the audit log" notice instead of the table; the
  Gear entry stays (QBO shows it to everyone; the engine decides).
- Audit-log dates follow server time: the engine reads `from` and `to` as whole days in the server's time zone
  (`to` runs to the end of that day there). That is why the default range sends no `to`.
- Sample data: a few fixture rows from `mocks/lists.ts`.

### 2. Classes and locations (G26)

- Gear → Lists: the **Tags** entry is replaced by **Classes and locations**, which opens `/classes`. All lists
  links to `/classes` and `/locations` separately. One component, `DimensionListPage`, serves both, with a two-tab
  switch at the top ("Classes" and the company's location label, e.g. "Departments").
- When tracking for that dimension is off, the tab shows a short explanation and, for users who can change
  preferences, a link to Settings → Advanced → Categories. No list request is made (the engine would answer
  `*_TRACKING_OFF`).
- The list: Name, Status; "Show inactive" checkbox (`include_inactive=true`). Actions per row: **Edit** (rename,
  inline dialog), **Make inactive** / **Make active**. **New** opens the same dialog. Duplicate and blank names show
  the engine's error under the field.
- Without `Preferences:Mutate` the list is read-only (New and the row actions are hidden).
- After a change, the `dimensions` query is invalidated, so transaction forms' class and location pickers update;
  an inactive option disappears from pickers but stays on saved transactions.

### 3. Export data (G21)

- Gear → Tools → **Export data** opens `/export`: one table of lists (Customers, Vendors, Products and services,
  Chart of accounts) and one of transactions (Invoices, Sales receipts, Payments received, Estimates, Credit memos,
  Bills, Bill payments, Expenses, Vendor credits, Journal entries). Each row has **CSV** and **Excel** buttons.
- The Customers, Vendors and Products and services list pages get an **Export** menu (CSV / Excel) in their toolbar,
  using the same helper.
- The download is named `<list>-<YYYY-MM-DD>.csv|xlsx` (e.g. `customers-2026-12-14.csv`). A failed export shows a
  toast with the engine's message; the button shows a spinner while the file is built.
- Rows the role can't view (`useCan(subject, 'View')`) are shown disabled with "Your role can't view this list."
- Report exports are not repeated here: each report already has its own export.
- Sample data: the buttons are disabled with "Exports read your company file; sample data has none."

### 4. Sales Overview

- Sidebar → Sales & Get Paid → **Overview** (`/sales`) loses its `planned` flag. The page shows:
  - a money bar built from the invoices the app already loads (`q.invoices()`), with the same segments as the
    Invoices page (Overdue, Not due yet, Paid) and their counts and totals; each segment opens the Invoices list
    with that segment selected (a new `?segment=` search param on `/invoices`);
  - quick actions: Create invoice, Receive payment, Create estimate, Add customer;
  - links to All sales, Invoices, Estimates, Customers, Products and services, Deposits.
- The totals come from one pure function, `invoiceSegments(invoices, today)`, moved out of `InvoicesPage.tsx` so
  both pages share it and the figures always match.

### 5. All lists, Feedback, Privacy

- **All lists** (`/lists`, Gear and the Ctrl+Alt+L shortcut): a two-column page of links with one line of our own
  description each: Chart of accounts, Customers, Vendors, Products and services, Classes, Locations, Recurring
  transactions, Custom fields, Rules, Sales tax rates, Employees, Projects, Attachments. Only routes that exist.
- **Feedback** (`/feedback`): how to report a bug or ask for a feature (the project's public issue tracker) and where
  the install and upgrade docs live. The URLs live in one constants file, overridable by `VITE_FEEDBACK_URL` and
  `VITE_DOCS_URL` so an operator can point their users at their own help desk.
- **Privacy** (`/privacy`): what this install stores (company data in the operator's database, uploaded files in the
  operator's storage), who can see it (members of the company, by role), that third-party telemetry is off unless
  the operator sets keys, and that the operator, not the Evenbooks project, controls the data. Our own words.

### 6. Menu clean-up

- Remove **Bookmarks** and **All apps** from the top rail and **Receipts** and **My accountant** from the Accounting
  hub (`app/nav.ts`). The `planned` flag is then unused by any nav link; keep the type for later slices.
- Fix the Ctrl+Alt+L handler to navigate to `/lists` instead of the catch-all.
- `PlaceholderPage` copy no longer talks about "Phase 1 mockup screens": it says the screen is not built yet and
  links Home. It stays for the entries other slices own (Custom form styles G18, unbuilt "+ New" types, Switch
  company until P9b).

### 7. Company name in the top bar

- For engine sessions the top-bar company menu shows the signed-in company's real name, not the sample names. The
  menu shows only that company as plain text, not a clickable item, until switching arrives in P9b; "Add a
  company…" stays disabled. Sample sessions keep the
  sample list.

## P9a data and http layer

- P9a calls live in their own `ListsSource` (`data/lists/source.ts`, types in `data/lists/types.ts`): the engine
  version is `data/lists/engine.ts`, the sample-data version `mocks/lists.ts`.
  - `dimensionOptions(kind, includeInactive)`, `createDimensionOption(kind, name)`,
    `editDimensionOption(kind, id, { name?, active? })`;
  - `auditLogs(query)`, `auditFilterOptions()`;
  - `exportList(resource, format): Promise<Blob>` through `requestBlob` with the Accept header.
- `ObPath` (`data/engine/http.ts`) gains `'/api/ob/classes/{id}'` and `'/api/ob/locations/{id}'`; `/api/audit-logs`,
  `/api/export` and `/api/users` are in the generated spec.
- `data/lists/engine.ts` (`dimensionError`) maps the dimension codes to our own messages.
- Queries (`data/lists/queries.ts`): `listsQ.dimensionOptions(kind, includeInactive)`, `listsQ.auditLogs(query)`,
  `listsQ.auditFilterOptions()`.
- Export resources (`features/export/export-targets.ts`) use the engine's resource names: the engine singularizes
  the name and turns it into a model name (`payment-received` becomes `PaymentReceived`).

## P9a edge cases

- Tracking turned off after classes were added: the tab shows the "tracking is off" state; turning it back on shows
  the same classes (the engine keeps the category).
- Renaming to the name of an inactive option: the engine refuses (`NAME_EXISTS`); the message suggests making the
  inactive one active instead.
- Audit log with a `from` after `to`: the date-range control prevents it.
- Audit log filter-options 403: the filters are hidden, the table still tries (and shows the role notice on 403).
- Export of an empty list: the engine returns a header-only file; the download still happens.
- XLSX served with `application/xlsx`: the blob is saved with the
  `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` type so the browser names it correctly.

## P9a tests

Vitest (written first where they test logic):

1. `data/lists/engine.test.ts`: classes and locations list (with and without `include_inactive`), create and edit
   send the right method, path and body; snake_case rows normalise; audit-log query building (`page_size`, dates,
   filters) and filter-options mapping.
2. `features/audit-log/audit-log-model.test.ts`: the default range sends no `to`.
3. `features/export/export-model.test.ts`: the lists and transaction types, file-name helper, role check;
   `features/export/export-engine-names.test.ts`: every export resource, run through the engine's own name rule,
   is a registered exportable model.
4. `features/dimensions/DimensionListPage.test.tsx`: tracking off state, read-only without `Preferences:Mutate`,
   add / rename / deactivate / show inactive on sample data.
5. `features/audit-log/AuditLogReportPage.test.tsx`: renders rows, paging, the role notice on 403.
6. `features/invoices/invoice-segments.test.ts`: overdue / not due yet / paid buckets on fixed dates, including a
   partially paid overdue invoice and a voided one; the Invoices page and Sales Overview use the same function.
7. `app/nav.test.ts` (or the existing nav test): no rail or hub link is `planned`; Bookmarks, All apps, Receipts and
   My accountant are absent; every Gear entry except Custom form styles and Switch company resolves to a registered
   route that is not the catch-all.
8. `features/export/ExportPage.test.tsx`: a row the role can't view is disabled; sample mode disables all.

Playwright (live engine), `e2e/small-items.spec.ts`:

- **Classes and locations:** `newCompany()`, turn class tracking on in Settings → Advanced, Gear → Classes and
  locations, add "North", add "South", rename "South" to "Coast", make "North" inactive; it disappears from the list
  and from the active list the class pickers read (`GET /api/ob/classes`); "Show inactive" lists it; make it active
  again.
- **Audit log:** create a customer and an invoice through the UI, then Gear → Audit log shows the invoice creation
  by "Web Tester" in the default range; filtering by event type narrows the table.
- **Export:** Gear → Export data, Customers CSV downloads a file whose header row and one customer name are
  checked; Invoices Excel downloads a non-empty `.xlsx`; the Customers page Export menu downloads the same CSV;
  `GET /api/export` answers 200 as CSV for every resource the page offers.
- **Pages and menus:** Sales Overview shows the invoice in "Not due yet" and its segment opens Invoices; All lists
  links open their pages; Feedback and Privacy render; the sidebar has no Bookmarks, All apps, Receipts or My
  accountant; Ctrl+Alt+L opens All lists.

Run locally on dev port 5201 against a stack slot, plus the CI "Web Playwright tests" job.

## P9a acceptance criteria

1. Gear → Audit log opens `/reports/audit-log`; a user with `AuditLog:View` sees financial events with date, user,
   event and name, filters by date range, user and event type, and pages through results; a user without it sees
   the role notice; the Reports page lists Audit Log as available (vitest + e2e).
2. Gear → Classes and locations opens `/classes`; an admin adds, renames, deactivates and reactivates classes and
   locations; inactive ones leave the transaction pickers and come back when made active; a role without
   `Preferences:Mutate` sees the list read-only; with tracking off the page explains how to turn it on (vitest +
   e2e).
3. Gear → Export data downloads CSV and Excel files for customers, vendors, products and services, the chart of
   accounts and each transaction type listed above; the Customers, Vendors and Products and services pages export
   from their toolbar; rows a role can't view are disabled (vitest + e2e).
4. Sales Overview, All lists, Feedback and Privacy are real pages; their figures and links work (vitest + e2e).
5. Bookmarks, All apps, Receipts and My accountant no longer appear in any menu; no rail or hub link is `planned`;
   Gear entries other than Custom form styles (P8) and Switch company (P9b) never open `PlaceholderPage` (vitest).
6. `pnpm -C packages/web test`, `typecheck`, `lint`, Prettier and the new e2e spec pass; ROADMAP's M8 row notes P9a.
   Copy is our own wording; no QuickBooks text, logos or colours.

## P9b (later PR): scope and acceptance

1. **Bad-debt write-off (G22).** On an open or partially paid invoice, the form's More menu offers **Write off**. A
   dialog asks for the date (default today, not before the closing date), the expense account (default an account
   named "Bad debt" when one exists, otherwise the user picks an expense account) and an optional reason. After
   saving, the invoice shows "Written off" with the amount, and the menu offers **Cancel write-off**.
   Acceptance: writing off an invoice with an open balance of 120.00 posts one balanced entry, debit the expense
   account 120.00 and credit Accounts Receivable 120.00, and the invoice's open balance and the A/R aging drop to
   zero; cancelling removes the entry; a date inside a closed period is refused; the invariant script checks that
   every written-off invoice has a balanced write-off entry equal to its written-off amount (server e2e, invariant,
   vitest, Playwright).
2. **Switch company (G24).** The top-bar company switcher and Gear → Switch company list the user's companies from
   `GET /api/workspaces`. Choosing one changes `session.organizationId`, clears the query cache and opens Home for
   that company. Acceptance: a user who belongs to two companies sees both names; switching shows the second
   company's customers and not the first's; a company the user has left is not listed (Playwright with two built
   companies; vitest for the session swap).
3. **G27 decision and acceptance.** Decision: Evenbooks has no "features" switchboard. Every feature it ships is on
   for every company and lives in its own menu (budgets, sales tax, recurring transactions); landed cost, warehouses
   and batch tracking are P10 decisions; SMS is out of scope. Upstream's "accountant" preferences are accounting
   settings, which the web Settings page already covers except account numbers; an accountant contact record is out
   of scope (Manage users covers inviting an accountant). Acceptance: in Settings → Advanced → Chart of accounts an
   admin turns **Enable account numbers** on (saved as `accounts.account_code_required` and
   `account_code_unique`), after which a new account without a number, or with a duplicate number, is refused; no
   Settings row for a shipped feature says "Not available yet" because of a missing feature switch (vitest + e2e).
4. **G29 decision and acceptance.** Decision: journal templates are unscheduled recurring templates; upstream
   `manual-journal-templates` stays unused. Acceptance: on a journal entry form the user picks **Make recurring**,
   chooses the Unscheduled type and saves the template; on Recurring transactions **Use** on that template creates a
   new balanced journal entry dated today with the template's lines; an unbalanced template can't be saved (vitest +
   Playwright).

## Out of scope

- QuickBooks-style free-form transaction tags (the Gear entry was a placeholder for them): post-1.0.
- Receipt capture, a dedicated accountant workspace, bookmarks and an app directory (parity doc decisions).
- Exporting report data from the Export page (each report exports itself) and a "download everything" archive.
- Creating a new company from the switcher ("Add a company…" stays disabled; P1's setup covers first companies).

## Decisions (approved 2026-12-14)

1. Export relies on the engine's per-resource View permissions (added by the route-permission work); the web hides
   export for lists the role can't view. P9a merges after that work.
2. Gear "Tags" is renamed "Classes and locations".
3. Feedback and docs links default to the project's public issue tracker and docs, with `VITE_FEEDBACK_URL` and
   `VITE_DOCS_URL` overrides for operators.
4. The read-only company name fix in the top bar moves into P9a (section 7); switching stays in P9b.
