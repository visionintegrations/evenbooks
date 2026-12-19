# M7 item 2: Projects, time tracking, labor cost

Roadmap: Milestone 7, "Projects, time tracking, labor cost" (PLAN Phase 6 "Server gaps (P1)"). Gap rows **J1**
projects (P1/L), **J2** time tracking + billable time to invoices (P1/L), **J3** labor cost rates (P1/M), R5 "profit
by project" widget (later). GAP_ANALYSIS risk 8 (adopt the dormant upstream schema). UX_PARITY_SPEC §3.18 (time
forms), §1.3 hubs 5-7 (Projects, Time, Team), §2.1 "+ New" Employees column, customer detail "Projects" tab, Advanced
settings "Projects" and "Time tracking".

## Problem

A switching user groups a job's activity under a **project** that belongs to a customer, records hours against it
(one entry at a time or a week at a time), pulls billable hours onto the customer's invoice, and reads whether the
job made money, with labor priced at each worker's cost rate. Only the invoice and the ordinary bills, expenses and
journals post; time and labor cost never write the GL.

## What exists today

| Piece                                                                                                                                                                                                                                                                                       | Where                                                                                                        | Reuse?                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dormant `projects` (`name`, `contact_id`, `deadline`, `cost_estimate DECIMAL(8,2)`, `status` string, timestamps), `tasks`, `times` (`duration` int, `taskId`, no worker, rate or billing state)                                                                                             | tenant migration `20220429121920_create_projects_table.ts`                                                   | **`projects`: yes** (extend). `tasks`/`times`: **no**, left dormant (wrong shape: no worker, unit-less int duration, v1 task billing)                |
| `projectId` columns: `accounts_transactions`, `sales_invoices` (header), `bills` (header), `items_entries` (line), `expense_transaction_categories` (line), `manual_journals_entries` (line)                                                                                                | same migration + `20220429121922`                                                                            | **Yes**: the project link. No link table needed                                                                                                      |
| GL writers that already stamp `projectId`: `BillsGL.ts:84` (header, all lines), `ExpenseGL.ts:84` (per category line), `ManualJournalGL.ts:70` (per entry), landed cost, recurring journals; A1 `VoidLedger.ts:83` copies it onto reversals                                                 | `modules/Bills`, `Expenses`, `ManualJournals`, `ob/Void`                                                     | Yes. **Gaps**: `SaleInvoices/ledger/InvoiceGLEntries.ts` and `SaleInvoiceCostGLEntries.ts` drop it; bill item lines ignore `items_entries.projectId` |
| `AccountTransaction.filterByProjects` modifier, `Ledger.whereProject`                                                                                                                                                                                                                       | `Accounts/models/AccountTransaction.model.ts:236`, `Ledger/Ledger.ts:129`                                    | Report filtering                                                                                                                                     |
| `GET /manual-journals/projects` (id, name) + journal project validation reading `projects`                                                                                                                                                                                                  | `ManualJournals/queries/GetManualJournalProjects.service.ts`, `CommandManualJournalValidators.service.ts:80` | Keeps working; journal grid picks projects from it                                                                                                   |
| `project.*` / `projectTask.*` event names (no emitters)                                                                                                                                                                                                                                     | `common/events/events.ts:651`                                                                                | Reuse the `project.*` names for our emitters                                                                                                         |
| B3 invoice wrapper `POST/PUT /api/ob/sale-invoices` (`delayed_transaction_ids` → appended lines), WeakMap pending-link context, `DelayedInvoiceLinkSubscriber` (lock `FOR UPDATE` on `onCreating`, link on `onCreated`, re-match on edit, release on delete and on A1 `ob.document.voided`) | `ob/DelayedTransactions/`                                                                                    | **The billing pattern for time**, and the seam to share with Core                                                                                    |
| C3 `LedgerRowsReader`, `ob/reports/transactions` (drill target), `REPORT_TYPES`, saved reports, BigInt-thousandths money                                                                                                                                                                    | `ob/Reports/`                                                                                                | Profitability and drill-down                                                                                                                         |
| A2 class/location JSON on lines                                                                                                                                                                                                                                                             | `ob/Dimensions`                                                                                              | Time entries carry it to the invoice line                                                                                                            |
| Core's draft M7-3 (`docs/evenbooks/design/m7-po-1099-mileage.md`, untracked): `ob_billable_charges` + drawer, Q10 "Projects adds `source_type = 'time'`"                                                                                                                                    | Core                                                                                                         | See Boundaries                                                                                                                                       |
| No employee entity anywhere in the engine                                                                                                                                                                                                                                                   |                                                                                                              | Build a minimal one                                                                                                                                  |
| Web: nav `projects` / `time` hubs `planned: true` (`app/nav.ts:95-106`); "+ New" Single time activity / Weekly timesheet disabled (`app/new-menu.ts:77`); B3 `AddToInvoiceDrawer` (`features/delayed/`) used by `InvoiceFormPage`                                                           | `packages/web/src/`                                                                                          | Fill placeholders; generalise the drawer                                                                                                             |

## Key decisions

1. **Adopt `projects` and the existing `projectId` columns** (risk 8). They are already written to the GL by bills,
   expenses and journals and filtered by the ledger model; a link table would duplicate them and would not reach
   `accounts_transactions`. We add columns to `projects` in an Evenbooks migration (precedent: `ob_customer_terms`
   alters `sales_invoices`) and make two small GL edits so invoices and bill item lines carry the tag (logged in
   the git history). `tasks`/`times` stay dormant and unused; check upstream activity on them at each sync.
2. **Time is a new table `ob_time_activities`, non-posting.** Duration is stored as **integer minutes** (exact; hh:mm
   entry and start/end/break both reduce to minutes). Money is derived with fixed rules, never floats:
   `billable_hours = round_half_up(minutes / 60, 2)`, `billable_amount = round_half_up(billable_hours × bill_rate, 2)`,
   `labor_cost = round_half_up(minutes × cost_rate / 60, 2)`. The invoice line uses `quantity = billable_hours`,
   `rate = bill_rate`, so the engine's `qty × rate` equals `billable_amount` to the cent.
3. **Labor cost never posts.** Time × cost rate is a management cost shown only in project reports, labelled as not
   in the books. Real labor cost reaches the GL only through what the user already posts (a contractor's bill or a
   payroll journal tagged to the project). No payroll in v1.
4. **Workers**: employees get a minimal `ob_employees` table (Team hub); contractors are existing vendors. Cost rates
   are effective-dated per worker; each time entry **snapshots** `cost_rate` and `bill_rate` at save, so later rate
   changes never rewrite past profitability (an explicit "re-price" action is a follow-up).
5. **Billable time reaches invoices through the B3 wrapper and a shared billable-items seam** (see Boundaries).
   Billed time is locked; voiding the invoice (A1) or deleting a draft invoice releases it.

## Scope in familiar terms

- **Projects** (hub "Projects"; Advanced setting "Projects" on/off). List columns: Project name, Customer, Status,
  Start, End, Income, Costs, Profit (from the report reader). **New project** drawer: Project name, Customer
  (required, active), Start date, End date, Notes; optional Cost estimate. Status **In progress** → **Completed** or
  **Canceled**, reversible. Picking a project anywhere a customer is picked ("Customer/Project" combobox) means
  customer = project's customer plus `project_id`. Project-tagged transactions in v1: invoices (header), bills, expenses
  and checks (per line), journal entries (per line), time. Estimates, sales receipts, credit memos, vendor credits: Q2.
- **Time** (hub "Time"; "+ New" Employees column). **Single time activity** field order: Name (employee or vendor),
  Date, Customer/Project, Service (non-inventory or service item), Billable checkbox + rate per hour, Class/Location,
  "start and end times" toggle (Start, End, Break) else Time (hh:mm), Description; footer shows total time and
  billable amount. **Weekly timesheet**: Name, week picker (week starts per company setting), rows of
  Customer/Project, Service, Billable + rate, Description, Mon-Sun hour cells, row totals, footer day totals; each
  non-empty cell saves as one time activity sharing a `timesheet_group_id`. Time entries list: Date, Name,
  Customer/Project, Service, Duration, Billable, Status (Not billable / Unbilled / Billed / Pending), Invoice no.
- **Labor cost**: Cost rate per hour on the employee and on the vendor (Team → Employees / Contractors), with
  effective date. A project's profitability = income − costs in books − labor cost from time.
- **Billable time on invoices**: choosing a customer or project on an invoice opens the "Add to invoice" drawer with
  its unbilled billable time (filtered to the project when one is picked); added entries become lines (service item,
  description "date · worker · notes", qty hours, rate). Saved → time status Billed, locked.

## Data model (tenant migration `2026xxxx_ob_projects_time.ts`)

- **alter `projects`**: add `start_date` date, `description` text, `created_by` int, `completed_at` datetime;
  widen `cost_estimate` to `DECIMAL(13,3)`; index (`contact_id`, `status`). `status` values `in_progress` |
  `completed` | `canceled` (existing rows: null → `in_progress`); `deadline` is the End date. Unique (`contact_id`, `name`).
- **`ob_employees`**: `id`, `display_name` (≤ 100), `first_name`, `last_name`, `email`, `phone`, `active`,
  `default_bill_rate` DECIMAL(13,3) null, `notes`, timestamps. Never hard-deleted once referenced (deactivate).
- **`ob_cost_rates`**: `id`, `worker_type` enum(`employee`,`vendor`), `worker_id`, `cost_rate` DECIMAL(13,3),
  `effective_from` date; unique (`worker_type`, `worker_id`, `effective_from`).
- **`ob_time_activities`**: `id`, `worker_type`, `worker_id`, `date`, `customer_id` null, `project_id` null (FK
  projects), `item_id` null, `description` varchar(1000), `minutes` int unsigned (1..1440 per entry), `start_time`,
  `end_time`, `break_minutes` (nullable, display only), `billable` bool, `bill_rate` DECIMAL(13,3) null,
  `cost_rate` DECIMAL(13,3) null (snapshot), `tracking_categories` JSON, `timesheet_group_id` uuid null,
  `status` enum(`unbilled`,`billed`) (meaningful only when billable), `invoice_id` null, `invoice_line_index` null,
  `billed_at`, `created_by`, timestamps. Index (`customer_id`, `billable`, `status`), (`project_id`, `date`),
  (`worker_type`, `worker_id`, `date`), (`invoice_id`).
- **`ob_project_settings`** (settings group): `projects_enabled`, `time_billable_by_default`, `week_start`.
- Engine edits (logged): `InvoiceGLEntries.ts` common entry `projectId: this.invoice.projectId`;
  `SaleInvoiceCostGLEntries.ts` the same for COGS; `BillsGL.ts` item/category entry `projectId: entry.projectId ??
this.bill.projectId`. Projects are non-posting records: an empty project may be deleted; one with any linked
  transaction or time answers `PROJECT_HAS_TRANSACTIONS` (set Canceled instead).

## API (`modules/ob/Projects`, `modules/ob/Time`; snake_case on the wire)

- `GET /api/ob/projects?customer_id&status&search`, `POST /api/ob/projects`, `GET/PUT/DELETE /api/ob/projects/:id`,
  `POST /api/ob/projects/:id/status` `{status}`; `GET /api/ob/projects/:id/summary` (income, costs_in_books,
  labor_cost, profit, unbilled_time_amount, hours) ; `GET /api/ob/projects/:id/transactions` (C3 document list
  filtered by project).
- `GET/POST /api/ob/employees`, `PUT /api/ob/employees/:id`, `POST /:id/deactivate|reactivate`;
  `GET/PUT /api/ob/cost-rates/:worker_type/:worker_id` (list + upsert effective rows).
- `GET /api/ob/time-activities?from&to&worker_type&worker_id&customer_id&project_id&billable&status`,
  `POST`, `GET/PUT/DELETE /api/ob/time-activities/:id`; `GET /api/ob/timesheets?worker_type&worker_id&week_of`,
  `PUT /api/ob/timesheets` (whole week: upsert rows, delete removed unbilled cells, one transaction).
- Billable picker: `GET /api/ob/billable-items?customer_id&project_id` (shared seam, see Boundaries) and the B3
  wrapper `POST/PUT /api/ob/sale-invoices` gains `time_activity_ids: number[]` (or the shared
  `billable_items: [{source:'time', id}]` form once agreed with Core).
- Errors: `PROJECT_CUSTOMER_REQUIRED`, `PROJECT_NAME_TAKEN`, `PROJECT_CUSTOMER_MISMATCH` (document customer ≠
  project's customer), `PROJECT_NOT_ACTIVE` (new tagging on canceled projects refused), `PROJECT_HAS_TRANSACTIONS`,
  `TIME_INVALID_DURATION`, `TIME_ITEM_NOT_SERVICE`, `TIME_RATE_REQUIRED`, `TIME_ACTIVITY_BILLED` (edit/delete of a
  billed entry), `TIME_ACTIVITY_NOT_UNBILLED`, `TIME_ACTIVITY_CHANGED` (version mismatch), `TIME_CUSTOMER_MISMATCH`,
  `EMPLOYEE_IN_USE`.
- Permissions (upstream `AbilitySchema.ts`): subjects `Project` and `TimeActivity` (View/Create/Edit/Delete),
  `Employee` (manage). Rate fields (cost rates, `labor_cost`, profitability) need `Project:ViewCosts`, so a
  time-entry user never sees others' cost rates.

## Accounting rules (test first; invariants prefix `m72_`)

- **AR1 Non-posting.** Creating, editing or deleting projects, employees, cost rates and time activities leaves the
  GL row count and trial balance unchanged. Labor cost appears in no GL-based report (P&L, TB, BS).
- **AR2 Project tag consistency.** An invoice's `projectId` project belongs to its customer; every GL row of a
  project-tagged invoice (income, A/R, tax, COGS) carries the `projectId`; A1 reversals carry it too, so a voided
  invoice nets to zero in project income.
- **AR3 Billed time integrity.** A `billed` time activity has a non-null `invoice_id` pointing to a non-voided,
  non-deleted invoice with a line at `invoice_line_index` whose item, quantity (`billable_hours`) and rate match;
  conversely a time entry linked to a voided invoice is `unbilled` with null `invoice_id`.
- **AR3a Time income under its project.** Billed time posts its income under the time entry's project. With no
  invoice project, entries that all share one project give the invoice that project; entries from different
  projects (or a mix of project and no-project time), or from another project than the invoice, are refused
  (`TIME_PROJECTS_MIXED` / `TIME_PROJECT_MISMATCH`, 400). An edit that moves an invoice to another project while it
  still carries time from the old one is refused too.
- **AR4 Amount rule.** For every billed time line: line amount = `round(billable_hours × bill_rate, 2)` and
  `billable_hours = round(minutes / 60, 2)`; Σ billed time amounts on an invoice = Σ of those lines.
- **AR5 Billed once.** No time activity is linked to two invoices; two parallel invoices pulling the same entry → one
  succeeds, the other `TIME_ACTIVITY_NOT_UNBILLED` with nothing written (rows locked `FOR UPDATE`, sorted by id).
- **AR6 Locking.** A billed entry cannot change minutes, rate, item, customer/project, billable or be deleted;
  description edits are allowed. Releasing (void/draft delete/line removed on edit) returns it to `unbilled`.
- **AR7 Profitability ties to GL.** For each project and period/basis: report income = Σ income-account GL rows with
  that `projectId` (= P&L filtered to the project); costs in books = Σ COGS/expense rows with that `projectId`;
  Σ over all projects + "no project" = P&L totals. Labor cost = Σ time `labor_cost` in the period, shown separately.

**Worked example.** Project "Kitchen remodel" (customer C). Employee E: 7h30m on it, billable at 80.00, cost
rate 30.00. Contractor bill 400.00 tagged to the project. Invoice INV-9 pulls the time.

| Step                                                                  | GL                         | Project report                                    |
| --------------------------------------------------------------------- | -------------------------- | ------------------------------------------------- |
| Time saved                                                            | none                       | labor cost 225.00 (not in books), unbilled 600.00 |
| Bill: Dr Subcontractors 400.00 / Cr A/P 400.00 (line project = P)     | posts                      | costs in books 400.00                             |
| INV-9: Dr A/R (C) 600.00 / Cr Services income 600.00, `projectId` = P | posts                      | income 600.00; time Billed                        |
| Profit                                                                |                            | 600.00 − 400.00 − 225.00 = −25.00                 |
| Void INV-9 (A1 reversal, tagged P)                                    | Dr Income 600 / Cr A/R 600 | income 0.00; time back to Unbilled                |

## Reports (C3 report centre, category "Projects" / "Employees")

- **Project profitability summary** (`project-profitability`): one row per project (status filter), columns Income,
  Costs in books, Labor cost (time), Total costs, Profit, Margin %; period + accounting basis; drill: Income/Costs →
  `ob/reports/transactions?project_ids=` (new filter on the C3 reader, plus `project_id` group-by), Labor → time
  activities report. **Project profitability detail** on the project page (by account + labor by worker).
- **Time activities by employee detail** and **by customer detail** (`time-activities`, `group_by=worker|customer`):
  date, worker, customer/project, service, duration, billable, rate, amount; totals per group.
- **Unbilled time** (`unbilled-time`): billable, unbilled entries by customer/project with amount; drill opens a new
  invoice for that customer with the drawer pre-filled.
- Add the three keys to server `REPORT_TYPES` so they can be saved; permissions in `reportPermissions.ts`
  (labor/cost columns need `Project:ViewCosts`). P&L "Display columns by" gains **Projects** (follow-up if large).

## Web (`packages/web`)

- Routes `/projects`, `/projects/$id` (tabs **Overview**: income/costs/profit tiles, unbilled time, status actions;
  **Transactions**: project-filtered document list with New transaction ▾; **Time activity**; **Project reports**:
  profitability detail), `/time` (entries list, filters, Billable status), `/time/new` (single, full-screen form
  layout), `/time/timesheet` (weekly grid, keyboard and `quickmath` cells), `/team/employees` (+ cost rate), vendor
  form gains Cost rate. Customer detail gains a **Projects** tab. Nav `planned` flags and "+ New" items flip on when
  `engine/capabilities.ts` detects `ob/projects`.
- "Customer/Project" combobox component (customer rows with indented project rows) used by invoice header, expense,
  check and bill lines, journal Name column, time forms.
- Invoice: the generalised drawer (below) lists Billable time (date, worker, service, hours, rate, amount) next to
  B3 delayed charges; picked entries render as read-only rows until save, as B3 does.
- Data: `ds()` additions in `data/engine/projects.ts`, `time.ts`; mocks in `mocks/projects.ts`; queries in
  `data/queries.ts`. Permissions via `useCan()` with the new subjects.

## Boundaries

- **Core (M7 item 3, billable expenses with markup) shares the invoice picker.** Core's draft makes
  `ob_billable_charges` the single drawer source and expects Projects to add `source_type='time'`. Proposal for
  agreement before either slice merges: one engine **`BillableSource` registry** in `ob/common/billables/`
  (`key`, `listOpen({customer_id, project_id})` → normalised rows `{source, id, date, description, item_id?,
quantity, rate, amount, currency, version}`, `lockAndValidate(ids, invoice, trx)`, `link(ids, invoiceId,
lineIndexes, trx)`, `release(invoiceId, trx)`), one `GET /api/ob/billable-items` endpoint and one wrapper key
  `billable_items: [{source, id, markup_percent?}]`. Sources: `delayed` (B3), `expense`/`bill`/`trip` (Core),
  `time` (this). Time keeps its billing state on `ob_time_activities` because its line shape (service item, qty =
  hours, rate) and locking differ from cost + markup; if Core prefers one physical table, time can mirror rows into
  `ob_billable_charges` instead. Web: one `BillableItemsDrawer` with one section per source. Also needed from Core:
  `project_id` on billable expense/bill lines (the "Customer/Project" column), so billable expenses filter by project.
  **Needs coordination with Core** (owner of the seam: whoever merges first builds the registry; the other adapts).
- **Sales** (M7 customer portal/payments): no overlap beyond invoices showing time lines; no portal time view.
- **Ops** (M7 item 4): custom fields may later target `Project` / `TimeActivity` (add to their allow-list, not
  here); **budgets by project** and report-builder sources for time are theirs, consuming our tables read-only.

## Slices (one PR per workstream; two slices)

**M7.2a Engine + invariants.** Migration, `ob/Projects`, `ob/Time`, employees, cost rates, the GL edits, project
validation subscribers (invoice/bill/expense/journal `onCreating`/`onEditing`: project exists, active, customer
match), time billing via the B3 wrapper and link subscriber (or the shared registry), void/delete release, the three
reports + `project_ids` filter, abilities, OpenAPI regeneration. _Acceptance_: AR1-AR7 hold; worked example
reproduces exactly; parallel pull → one billed; plain engine invoice edit that drops a time line releases it;
billed entry edit refused; project delete with transactions refused; P&L by project partitions the P&L.
_Tests_: Jest unit (minutes→hours→amount rounding table incl. 20 min @ 100.00 = 0.33 h → 33.00; effective rate
lookup; timesheet diff; status transitions; validation per document); server e2e `test/ob-projects.e2e-spec.ts`,
`test/ob-time.e2e-spec.ts`, `test/ob-time-billing.e2e-spec.ts` (bill, void releases, `Promise.all` × 5 pulls,
draft delete, GL row counts, profitability = filtered P&L). _Invariants_ (`m72_`): `m72_time_non_posting`,
`m72_project_tag_on_invoice_gl`, `m72_billed_time_links_live_invoice`, `m72_time_line_amount_rule`,
`m72_time_billed_once`, `m72_void_releases_time`, `m72_profitability_ties_to_pnl`, `m72_projects_partition_pnl`.

**M7.2b Web.** Projects list/detail, time single/weekly/list, employees + cost rates, Customer/Project combobox
on the listed forms, drawer section, reports in the catalogue, capability gating. _Acceptance_: create project
from customer page → enter a weekly timesheet → add billable time to an invoice → project Overview shows income,
labor cost and profit equal to the engine summary; voiding the invoice shows the time as Unbilled again.
_Tests_: vitest (duration parsing hh:mm / decimal / start-end-break, timesheet grid model, combobox options,
drawer selection, abilities), stubbed-fetch wire tests, Playwright `e2e/projects-time.spec.ts` (the flow above).

**Upstream files** (the git history lines): `App.module.ts` (register modules); `Roles/AbilitySchema.ts` (+ i18n
`ability.json`); `SaleInvoices/ledger/InvoiceGLEntries.ts`; `SaleInvoices/SaleInvoiceCostGLEntries.ts`;
`Bills/commands/BillsGL.ts`.

## Risks

- Upstream revives Projects with its own module on the same tables: check at every sync (risk 8).
- GL edits in three upstream files: covered by `m72_project_tag_on_invoice_gl` and GL spec tests.
- Labor double count when a contractor both logs time with a cost rate and bills the project: the report shows the
  two lines separately; guidance and Q3.
- Timesheet saves up to 7 × rows entries per call: one transaction, cap 200 cells.

## Open questions

- Q1. Shared billable seam: registry with per-source state (proposed) or Core's single `ob_billable_charges` table
  with a `time` mirror? Who builds it first? (Core + Projects orchestrators.)
- Q2. Project tagging for estimates, sales receipts, credit memos and vendor credits: v1 or follow-up (proposed:
  follow-up; needs a `project_id` column and GL stamp on each)?
- Q3. Labor cost for vendor time: include when the vendor has a cost rate (proposed), or never include vendor time
  cost because their bills already post?
- Q4. Time approval (P2 in UX spec) and "Time-only" user role (U2): out of scope for v1 (proposed)?
- Q5. Should projects be importable by M1 (QuickBooks projects arrive as sub-customers): map to `projects` rows
  under the parent customer, or keep sub-customers (gap risk 7) and add projects later?
- Q6. One invoice line per time entry (proposed) or an option to group by service item/day?

## Decisions on open questions (Team Banking orchestrator, 2026-12-14)

1. **Billable seam:** follow Core's `ob_billable_charges` + single drawer design (m7-po-1099-mileage.md Q10); time adds
   `source_type = 'time'`. Whoever merges first creates the table/drawer; asked Core 2026-12-14. Until agreed, M7.2a ships
   the time-billing path via the B3 wrapper (`time_activity_ids`) behind the same lock/release rules, and M7.2b adapts.
2. **Project tagging on estimates, sales receipts, credit memos, vendor credits:** follow-up, not v1.
3. **Contractor (vendor) time:** cost rate applies to employees only. A vendor's cost reaches the project through its
   bills/expenses, so vendor time never adds labor cost (no double count). Vendor time can still be billable.
4. **Time approval and a time-only user role:** out of v1.
5. **QuickBooks importer mapping of projects (sub-customers):** follow-up for the M1 importer owner (Ops); note in KNOWN_ISSUES.
6. **Invoice lines:** one line per time entry (description = date + worker + entry description). Grouping is a follow-up.
7. **Agreed with Core 2026-12-14:** `ob_billable_charges.source_type` is a plain varchar (expense|bill|trip|time), not
   an enum, and has a nullable, indexed `project_id` copied from the source line's projectId. Core's slice 3b creates the
   table and drawer unless Banking needs it first (then Banking creates it with exactly that schema and tells Core
   first). Ping Core before touching the invoice drawer component.

## Implementation notes (M7.2a, engine)

What shipped in the engine slice, and where it differs from the text above:

- **Modules:** `modules/ob/Projects` (projects, employees, cost rates, project reports, project-tag validation
  subscriber) and `modules/ob/Time` (time activities, weekly timesheets, invoice billing link). Tenant migration
  `20261220120000_ob_projects_time.ts`. The planned `ob_project_settings` is the engine settings group `ob_projects`
  (`GET/PUT /api/ob/projects/settings`), not a table.
- **Invoice GL edit:** the common entry lives in `SaleInvoices/ledger/InvoiceAccrualGL.ts`, so the one-liner is there
  (not in `InvoiceGLEntries.ts`). COGS (`SaleInvoiceCostGLEntries.ts`) and bill item lines (`BillsGL.ts`, line project
  over header project) as planned.
- **Billing:** decision 1 is followed. Time reaches invoices only through the B3 wrapper (`time_activity_ids` on
  `POST/PUT /api/ob/sale-invoices`), one line per entry (decision 6). Time lines are appended before delayed-charge
  lines so B3's "last N lines" rule still holds. No `GET /api/ob/billable-items` endpoint and no
  `ob_billable_charges` table yet (Core's slice 3b owns it); the web picker reads
  `GET /api/ob/time-activities?customer_id=&billable=true&status=unbilled`.
- **Labor cost:** employees only (decision 3). `PUT /api/ob/cost-rates/vendor/:id` answers
  `COST_RATE_EMPLOYEES_ONLY`; vendor time can be billable and has no cost rate.
- **Reports:** `GET /api/ob/project-reports/project-profitability` (rows per project, a `no_project` row and totals,
  so projects + no project partition the P&L), `.../time-activities?group_by=worker|customer`, `.../unbilled-time`.
  The keys `project-profitability`, `time-activities` and `unbilled-time` are in `REPORT_TYPES`. The C3 transactions
  report gains `project_ids` (0 = no project); a `project` group-by and P&L "Display columns by Projects" are follow-ups.
- **Abilities:** subject `Project` (View/Create/Edit/Delete plus `view-costs`), `TimeActivity` (View/Create/Edit/
  Delete) and `Employee` (`manage-employees`). Cost rates, labor cost and profitability need `Project:view-costs`;
  without it the summary omits cost fields and time lists omit `cost_rate`/`labor_cost`.
  `GET /api/ob/employees` and `/employees/:id` need only `TimeActivity:View` (to pick a worker), but without
  `Employee:manage-employees` they return `id`, `display_name` and `active` only: email, phone, names, notes and
  `default_bill_rate` need `manage-employees` (`canManageEmployees`).
- **Cash basis:** invoice income on the cash basis comes from payment GL rows, which carry no project yet, so the
  project summary and profitability report are exact on the accrual basis only. Tagging payment rows is a follow-up.
- **Invoice project is header only (v1).** Invoice GL rows take the header project, so a `projectId` on an invoice
  line is refused (`PROJECT_INVOICE_LINE_PROJECT`). Bills keep line projects (line over header).
- **Locking:** a project edit takes the project row `FOR UPDATE` and re-checks its links in the same transaction;
  documents tagging a project take a share lock on it, so they don't wait on each other but a customer change waits
  for them (and they for it).
- **In use:** deleting a customer with projects or time, a vendor that worked time, or an item used by time answers
  `CONTACT_IN_USE_BY_PROJECTS` / `ITEM_IN_USE_BY_TIME` (400) before the engine's delete hits the foreign keys.

### Follow-ups (from the PR #45 review)

- Only the employee field limit has a non-admin e2e (`ob-projects`: invited `TimeActivity:View` user). Cost-field
  hiding and the other 403s still have unit tests only.
- The `m72_` invariants build their own data; they don't scan an existing company's time for AR3/AR5.
- The migration's `down()` doesn't drop the projects unique index or `cost_estimate`.
- Version checks compare `updated_at` at second precision; two edits in the same second look unchanged.
- Billing time onto an invoice needs only the SaleInvoice permission, not `TimeActivity` view.
- Time entry create/edit reads the project without a lock; a concurrent project customer change could leave the
  entry's customer stale (the invoice checks catch it at billing).
- The delete "in use" check runs before the engine's own transaction (customer/vendor deletes have no transaction
  at the event); a time entry saved in between still hits the foreign key as a 500.
