# B4a: recurring transactions for every type

ROADMAP Milestone 4, B4 (GAP C4). This note covers recurring templates only. Fiscal year and year-end close (C10)
come in a later PR.

## Problem

The engine can repeat only invoices (`/recurring-invoices`, `modules/RecurringInvoices/`) and manual journals
(`/recurring-journals`, an EE module behind the `recurring_journals` flag). Each has its own table, DTO copy and
queue. Bills, expenses/checks, sales receipts, estimates, credit memos, vendor credits and transfers cannot
recur. Nothing supports QuickBooks Online's **Reminder** or **Unscheduled** template types or "days in advance",
and there is no single Recurring transactions list.

## How QuickBooks Online behaves (UX_PARITY_SPEC §9.3, §1.3, §1.2)

- **Make recurring** on any transaction form opens a template with the form's content plus a schedule header:
  Template name, Type (**Scheduled** / **Reminder** / **Unscheduled**), and:
  - Scheduled: "Create N days in advance", Interval (Daily, Weekly, Monthly, Yearly, every N), Start date, End
    (None / By date / After N occurrences).
  - Reminder: "Remind N days before the transaction date", the same interval and dates.
  - Unscheduled: no schedule. The template is used by hand.
- **Recurring transactions** (Accounting hub, and gear menu → Lists) lists every template with these columns:
  Template name, Type, Txn type, Interval, Previous date, Next date, Customer/Vendor, Amount, and Action (**Use**,
  then **Edit** ▾ Duplicate / Pause / Resume / Delete). **Use** opens a new transaction from the template. Scheduled
  templates post on their own.
- Reminder templates show in a reminder list on their trigger date. The user then posts them with one click.

## Design

A new module, `packages/server/src/modules/ob/RecurringTransactions/`. It stores one template table for every type
and creates each transaction **through the engine's own create service**, so it gets the same validation, GL
posting, numbering, events, locking/closing-date checks and audit log as a hand-entered one.

- **Payload, not columns.** A template stores the type's create DTO as JSON (`payload`), exactly what the form would
  `POST`. When the template is saved, the payload is validated against the engine's DTO class (class-validator,
  `whitelist`), so a bad template fails early. It is validated again at each generation.
- **Type adapters** (`RecurringTxnTypes.ts`). Each type's adapter holds: the create service (resolved through
  `ModuleRef`, `strict: false`, the same way `ImportableRegistry` resolves importables, so no upstream module export
  needs editing), the DTO class, the date field, related dates that keep their offset (invoice and bill due date,
  estimate expiration date), the number field and how to number, the contact field, a total function and the engine
  `onCreated` event.

  | Txn type        | Engine create                                          | Date               | Number                                    |
  | --------------- | ------------------------------------------------------ | ------------------ | ----------------------------------------- |
  | `invoice`       | `SaleInvoicesImportable.importable`                    | `invoiceDate`      | auto                                      |
  | `sales_receipt` | `SaleReceiptsImportable.importable`                    | `receiptDate`      | auto                                      |
  | `estimate`      | `SaleEstimatesImportable.importable`                   | `estimateDate`     | auto                                      |
  | `credit_memo`   | `CreditNotesImportable.importable`                     | `creditNoteDate`   | auto                                      |
  | `bill`          | `BillsImportable.importable`                           | `billDate`         | generated `RT<id>-<yyyymmdd>[-n]`         |
  | `expense`       | `ExpensesImportable.importable` (expense and check)    | `paymentDate`      | none                                      |
  | `vendor_credit` | `VendorCreditsImportable.importable`                   | `vendorCreditDate` | auto                                      |
  | `journal_entry` | `ManualJournalImportable.importable`                   | `date`             | generated (engine ignores auto-increment) |
  | `transfer`      | `CreateBankTransactionService` (`transfer_to_account`) | `date`             | auto                                      |

  Bank **deposits** are left out. They belong to A5 (`ob/BankDeposits`), and B1 deposits/retainers is being built in
  parallel. They can be added later as one more adapter.

- **Schedule** (`schedule.ts`, pure). It reuses `@/utils/recurrence` (`addOccurrence`, month-end anchoring,
  `getFirstOccurrenceOnOrAfter`), the same helpers the recurring invoices module uses. `next_date` is the next
  transaction date. `trigger_date` is when to act: `next_date - days_in_advance` for Scheduled,
  `next_date - remind_days_before` for Reminder, and null for Unscheduled. A new template starts at the first
  occurrence on or after max(start date, today), so missed past periods are not back-filled. An existing template
  whose `next_date` has already passed (for example after the server was down) does catch up: each scheduler pass
  generates its past-due occurrences in order, up to `MAX_OCCURRENCES_PER_PASS` (100). The end condition is
  `end_date` or `max_occurrences`. When it is reached, the status becomes `completed` and `next_date` is null.
- **Idempotent generation.** `ob_recurring_runs` has a unique key on (`template_id`, `occurrence_key`). The key is
  the occurrence date for a scheduled run and `use:<uuid>` for a manual Use. The run row is inserted **inside the
  engine's create transaction** by a subscriber on that type's `onCreated` event (registered with
  `suppressErrors: false`). The pending run is carried in an `AsyncLocalStorage` context, as A6 does. No outer
  transaction or row lock is held around the engine call, which A6 showed starves the 7-connection tenant pool.
  - Two workers, or a worker plus a "Run now" click, can race on one occurrence. The second insert fails the unique
    key, the engine rolls back the second transaction, and nothing is duplicated.
  - The schedule then advances with a compare-and-set:
    `UPDATE … SET next_date = :new … WHERE id = :id AND next_date = :occurrence`.
  - A crash between the engine commit and the schedule update is repaired on the next pass: the run row exists, so
    the pass only advances.
  - A template's transaction never commits without its run row. If the subscriber gets the created event but cannot
    record the run (no id or no transaction in the payload), it throws and the engine rolls back. If the event never
    reaches it (an engine change), the creator records the run right after the commit, before anything can generate
    the occurrence again, and fails with `RECURRING_RUN_NOT_RECORDED` if even that is refused.
  - "Run now" calls on one template are chained in memory (`runNowChains`) so a burst of clicks gives consecutive
    occurrences. That chain serializes **per process only**. The real guard, across processes and instances, is the
    unique (`template_id`, `occurrence_key`) key plus the compare-and-set advance.
- **Scheduler.** It has its own BullMQ queue, `ob-recurring-transactions`, following the recurring invoices pattern:
  a repeatable scan every 10 minutes, deduplicated across instances, enqueues one job per active tenant. The job id
  is bucketed per minute, so concurrent scans collapse. Each tenant job generates every due Scheduled template, up
  to 100 occurrences per template per pass. Creating or resuming a template enqueues its tenant at once.
- **Failures.** A failure never advances the schedule. Two kinds:
  - **Terminal**: the engine rejected the transaction with a `ServiceError` (for example a transactions lock or
    closed period, or a deleted customer, vendor, item or account), the payload no longer validates, or a referenced
    record is gone. Retrying cannot help until someone changes the data, so the template pauses at once with
    `last_error` set. The Recurring transactions list shows the reason under the template name; Resume after fixing.
  - **Transient** (connection, timeout, anything else): it records `last_error`, increments `failure_count`, and
    pauses after 5 consecutive failures, the same rule as recurring invoices.
  - A success resets both.
- **Permissions.** Each action needs the matching engine ability on the type's subject (SaleInvoice, Bill,
  ManualJournal, Cashflow, …): reading needs `View`; creating, Use and Run now need `Create`; pausing needs `Edit`;
  deleting needs `Delete`. Editing and resuming need `Edit` and `Create` (on both types when an edit changes the
  type), because the user who edits or resumes takes the template over (`created_by` becomes them).
- **Scheduler and creator.** The scheduler runs as the organization owner. A tenant with no active owner is skipped
  with a warning; it never falls back to another user. Before it generates, it rebuilds the template creator's
  ability from their tenant user and role. If the creator was removed, inactivated, never accepted the invite, or no
  longer has `Create` on the type, the template pauses with `CREATOR_NOT_AUTHORISED` in `last_error` and nothing is
  posted. An authorised user resumes it to take it over. Once the check passes, the template's transactions are
  posted as the creator. The tenant job carries only the organization: the processor never takes a user id from the
  job (a save that triggers a run does not pass on the request user). It resolves the active owner itself.
- **Existing modules stay.** `/recurring-invoices` (it supports auto e-mail delivery) and `/recurring-journals` are
  untouched. The new list covers every type, including invoices and journals. Folding the old profiles into the new
  list is a follow-up.

## Data model (tenant migration `20261218120000_ob_recurring_templates.ts`)

`ob_recurring_templates`: `id`, `name` (unique), `txn_type`, `schedule_type` (scheduled | reminder | unscheduled),
`frequency` (day | week | month | year), `repeat_interval`, `start_date`, `end_date`, `max_occurrences`,
`days_in_advance`, `remind_days_before`, `status` (active | paused | completed), `next_date`, `trigger_date`
(indexed with `status`), `previous_date`, `occurrences_count`, `failure_count`, `last_error`, `contact_id`,
`amount` decimal(13,3), `currency_code`, `payload` (longtext JSON), `created_by`, timestamps.

`ob_recurring_runs`: `id`, `template_id` (FK, cascade), `occurrence_key` (unique with `template_id`),
`occurrence_date`, `kind` (scheduled | manual), `txn_type`, `txn_id`, `created_at`.

## API (`/api/ob/recurring-transactions`)

| Method | Path          | What                                                                                                                                                          |
| ------ | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/`           | List. Filters: `txn_type`, `schedule_type`, `status`                                                                                                          |
| GET    | `/reminders`  | Active Reminder templates whose trigger date ≤ today                                                                                                          |
| GET    | `/:id`        | One template with its payload                                                                                                                                 |
| GET    | `/:id/runs`   | Generated transactions (newest first)                                                                                                                         |
| POST   | `/`           | Create `{name, txn_type, schedule_type, frequency, repeat_interval, start_date, end_date?, max_occurrences?, days_in_advance?, remind_days_before?, payload}` |
| PUT    | `/:id`        | Edit (same body). A changed schedule recomputes `next_date` from max(start, today)                                                                            |
| DELETE | `/:id`        | Delete the template and its run history. Generated transactions are kept                                                                                      |
| POST   | `/:id/pause`  | Pause                                                                                                                                                         |
| POST   | `/:id/resume` | Resume from the first occurrence on or after today                                                                                                            |
| POST   | `/:id/use`    | Create one transaction now (`{date?}`, default today). The schedule is unchanged                                                                              |
| POST   | `/:id/run`    | Generate the next scheduled occurrence now (Scheduled/Reminder) and advance                                                                                   |

Errors are `ServiceError` types: `RECURRING_TEMPLATE_NOT_FOUND`, `RECURRING_TEMPLATE_NAME_EXISTS`,
`RECURRING_TXN_TYPE_INVALID`, `RECURRING_PAYLOAD_INVALID` (400 with the class-validator errors),
`RECURRING_END_DATE_INVALID`, `RECURRING_SCHEDULE_REQUIRED`, `RECURRING_TEMPLATE_PAUSED`,
`RECURRING_TEMPLATE_COMPLETED`, `RECURRING_TEMPLATE_UNSCHEDULED`, `RECURRING_JOURNAL_UNBALANCED`.

## Accounting entries

No new posting rules. Each generated transaction is posted by its own engine module. Examples:

- **Monthly rent bill**, 1,500.00 (Rent expense): each occurrence posts Dr Rent 1,500.00 / Cr A/P (vendor) 1,500.00,
  with the bill date set to the occurrence date and the due date shifted by the template's offset.
- **Monthly depreciation journal**, 250.75: Dr Depreciation expense 250.75 / Cr Accumulated depreciation 250.75. A
  template whose debits ≠ credits is refused at save (`RECURRING_JOURNAL_UNBALANCED`), and again by the engine at
  generation.
- **Weekly transfer**, 400.00, Checking → Savings: Dr Savings 400.00 / Cr Checking 400.00.

Money stays in the engine's decimal columns. The template `amount` is computed in integer thousandths from the
payload's decimal strings, never with floats.

## Edge cases

- Month-end anchoring: a monthly template starting on the 31st posts on the 30th/28th/29th and returns to the 31st
  (inherited from `addOccurrence`).
- With days in advance, the transaction is dated `next_date`. Only the creation moves earlier.
- A closed period (A1 closing date) or a transactions lock: the engine rejects the occurrence and the template
  pauses at once, with `last_error` naming the engine error.
- A deleted customer, vendor, item or account: the same as above.
- Two Use clicks create two transactions (different keys). Use never touches the schedule.
- Run on an Unscheduled template → `RECURRING_TEMPLATE_UNSCHEDULED`. Run on a paused template →
  `RECURRING_TEMPLATE_PAUSED`.
- Editing the payload never touches already generated transactions.
- Delete removes the template only. Posted transactions are never hard-deleted by this module.

## Test plan

- Jest (pure): schedule maths (initial next date, advance, trigger dates for each type, end by date and by count,
  pause/resume recompute, month-end); adapters (date and offset shifting, numbering, decimal totals, contact,
  journal balance); payload validation for each type.
- Jest (service, with fakes): a duplicate `onCreated` insert is treated as already generated and the schedule
  advances once; a terminal failure pauses at once, a transient one increments the count and pauses at 5; Use
  leaves the schedule alone; the run subscriber throws when it cannot record a run, and the creator records a
  run the subscriber never saw.
- Invariants (`accounting_invariants.py`, B4 section):
  - create scheduled templates for bill, expense, journal, invoice and transfer;
  - fire 6 parallel `run` calls at one template and expect exactly 6 distinct occurrence dates and 6 transactions,
    with no duplicate date;
  - confirm each generated amount equals the template amount to the cent;
  - expect Use to create a transaction and leave `next_date` unchanged;
  - confirm the background scheduler generates a template that is due today with no manual call;
  - the trial balance still balances.
- Web: Vitest for the schedule-label and payload mappers and the template dialog schema; Playwright for Make
  recurring from a bill, the list, Use, Pause/Resume and Delete.

## Upstream files touched

- `App.module.ts`: register `ObRecurringTransactionsModule` (one import line). It is already listed for the `ob`
  modules.
- No engine module edits. Create services are resolved through `ModuleRef` (`strict: false`).

## Web status (B4a)

Built in `packages/web/src/features/recurring/`:

- **Make recurring** in the footer of the bill, expense, check and invoice forms. It checks the form and saves its
  transaction as a template (the transaction itself is not saved). A recurring bill skips the bill no. check, since
  the engine numbers each generated bill.
- **Recurring transactions** list (Accounting hub): the QuickBooks columns, search, a Type filter, a reminders
  banner with **Create now**, **Use**, and an **Edit** menu with Edit schedule, Pause/Resume, Run now and Delete.

Follow-ups:

- The other types (sales receipt, estimate, credit memo, vendor credit, journal entry, transfer) recur through the
  API only, until their web forms exist. Each needs one `RecurringSource` case and the button in its form footer.
- **Duplicate** in the Edit menu, and editing a template's transaction content (the list edits the schedule only;
  today the content is changed by making a new template from the form).
- A gear menu → Lists entry for Recurring transactions.
