# M7.4a: Custom fields

Part of M7 item 4 (custom fields, bill approvals, budgets UI, report builder, scheduled reports). This note
keeps the shared context and the 4a slice; the other slices are designed separately.

Roadmap: Milestone 7, "Custom fields, bill approvals, budgets UI, custom report builder and scheduled reports"
(PLAN Phase 6 "Server gaps (P1)"). Gap rows: **U5** custom fields (P1/L), **P10** bill approval over a threshold
(P2/M), **R4** budgets by class/location/customer + budget vs actual (partial, P1/M), **R2** custom report builder,
save, schedule, email (P1/XL; "save" already shipped in C3). UX_PARITY_SPEC §6.1 (Custom reports tab, builder),
§6.3 "Saving and sharing" and "Scheduling", settings rows "Custom fields" and "Budgeting" (lines 96-97, 121).

## Problem

A switching user expects to: add their own fields (PO number, sales rep, crew no.) to customers, vendors and
forms; hold bills above an amount until someone approves them; enter a budget in a month grid, optionally per
class, location or customer, and compare it with actuals; build a report from columns and filters of their own
choosing; and have saved reports emailed on a schedule. None of these may change the books except approval,
which only decides _when_ a bill posts.

## What exists today

| Piece                                                                                                                                                                                                                                                                                     | Where                                                                                                                                 | Reuse?                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Upstream budgets: `budgets` (name, from/to), `budget_entries` (budget_id, account_id, date, `amount DECIMAL(13,3)`, unique budget+account+date), `budget_type` P&L/BS, CRUD, prefill from actuals, accounts list                                                                          | `modules/Budgets/`, tenant migrations `20261015000000_create_budgets_table`, `20261129120000_add_budget_type`                         | Yes: header + monthly totals. No subdivision (the unique key blocks it)                  |
| Upstream Budget vs Actual report (branches only), gated by `Features.BUDGETING` (`BudgetsFeatureGuard`), ability `AbilitySubject.Budget`                                                                                                                                                  | `FinancialStatements/modules/BudgetVsActual`, `Budgets/BudgetsFeatureGuard.ts`                                                        | Totals tie-out target; Evenbooks reports add subdivision columns                         |
| Custom fields                                                                                                                                                                                                                                                                             | none (0 hits)                                                                                                                         | Build new                                                                                |
| Approvals                                                                                                                                                                                                                                                                                 | sale estimates only (`ApproveSaleEstimate.service.ts`)                                                                                | No                                                                                       |
| Bill posting: `bills.opened_at`; GL written by `BillGLEntriesSubscriber` on `onCreated` / `onOpened`, rewritten on `onEdited`. `bill.onCreating` (payload `billDTO`, after DTO transform), `onEditing` (`oldBill`, `billDTO`), `onOpening` (`oldBill`) all run inside the UoW transaction | `Bills/commands/CreateBill.service.ts:82-106`, `OpenBill.service.ts:29-59`, `Bills.types.ts:60-101`                                   | **The approval gate**: an Evenbooks subscriber throws in these three events              |
| C3 reports: `ob/reports/transactions` (filters, group by, columns), `ob/saved-reports` CRUD, `ob_saved_reports` (name unique, report_type, options JSON ≤16 KB, created_by), ability `manage-saved-reports`, json+table row model                                                         | `modules/ob/Reports/`, migration `20261216120000_ob_saved_reports`                                                                    | Builder runs on the same ledger reader; builder specs are saved reports of type `custom` |
| A2 class/location on lines; C3 line contacts                                                                                                                                                                                                                                              | `modules/ob/Dimensions` (`reportDimensionScope`), `ob/Reports/lineContacts.ts`                                                        | Budget actuals by class/location/customer                                                |
| B4 scheduler: repeatable BullMQ scan every 10 min → one job per tenant; `schedule.ts` next-date maths                                                                                                                                                                                     | `modules/ob/RecurringTransactions/RecurringQueue.service.ts`, `schedule.ts`, `RecurringClock.service.ts`                              | **Yes**: same pattern for report schedules; extract `schedule.ts` to `ob/common/`        |
| Report export: `TableSheet.convertToXLSX/CSV`, `TableSheetPdf`                                                                                                                                                                                                                            | `FinancialStatements/common/`                                                                                                         | Server-side attachments for schedules and builder export                                 |
| Mail: `Mail` builder with `setAttachments`, `MailTransporter.send` (nodemailer), queued processors                                                                                                                                                                                        | `modules/Mail/`                                                                                                                       | Scheduled report emails, approval notices                                                |
| Web: `/reports`, `/reports/$key`, `CustomizePanel`, `ds()` data seam + `q.*` query factories, typed openapi-fetch paths; Gear menu already links `/settings/custom-fields` and `/budgets` (routes missing); nav "Budgets" `planned: true`; Settings shows "Custom fields" as unavailable  | `packages/web/src/features/reports/`, `data/queries.ts`, `data/source.ts`, `data/engine/`, `app/GearMenu.tsx:24,36`, `app/nav.ts:126` | Fill these placeholders                                                                  |

## Accounting rules (all slices)

- **AR1 Non-posting.** Custom fields, budgets, report definitions and schedules never write `accounts_transactions`.
  Creating, editing or deleting any of them leaves the GL row count and trial balance unchanged.
- **AR2 Approval gates posting.** With approvals on, a bill whose base-currency total is ≥ the threshold cannot be
  opened (no `opened_at`, no GL rows, no A/P, absent from Unpaid Bills, A/P aging and Pay bills) until its latest
  approval row is `approved` for an amount ≥ its current total.
- **AR3 Post once on approval.** Approving opens the bill through `OpenBillService` in the same transaction as the
  approval row; the bill's GL lines balance and are written exactly once (concurrent approve calls → one open).
- **AR4 Reject posts nothing.** A rejected bill stays a draft; it may be edited and resubmitted, or deleted as any
  draft can (drafts carry no GL). Approval history rows are never deleted (no FK cascade).
- **AR5 Budget roll-up.** For every budget, account and month: Σ `ob_budget_lines.amount` = `budget_entries.amount`,
  so the upstream Budget vs Actual and ours agree on totals. Money is `DECIMAL(13,3)`; even splits round to cents
  with the remainder in the last month.
- **AR6 Report tie-out.** A builder report over the same period/basis/accounts equals the standard report (P&L,
  TB) to the cent; filtering by a custom field value partitions the total (with + without = all).
- **AR7 Schedule idempotency.** One email per schedule per due date (unique run claim), even with several workers.

## Slice

### M7.4a Custom fields

**Familiar flow.** Gear → Custom fields: list (Name, Type, Used for, Print on form, Status) and **Add field**
drawer: Name; Data type (Text, Number, Date, Dropdown list with options); **Used for** checkboxes grouped
Customers / Vendors / Products and services / Sales forms (invoice, estimate, sales receipt, credit memo) /
Purchase forms (bill, expense, check, vendor credit); per form **Print on form**. Fields appear on the form header
after the standard header fields (below Terms/dates, before the line table, as UX_PARITY_SPEC §4 places them) and on
customer/vendor/product forms in an "Additional info" block. Lists get optional columns. Max 30 active fields.

**Data model** (tenant migration `2026xxxx_ob_custom_fields`):

- `ob_custom_fields`: `id`, `name` varchar(60), `data_type` enum(`text`,`number`,`date`,`dropdown`), `options` JSON
  (dropdown values, ≤ 100), `active` bool, `sort_order`, `created_by`, timestamps; unique active name.
- `ob_custom_field_targets`: `field_id`, `entity_type` (allow-list: `Customer`, `Vendor`, `Item`, `SaleInvoice`,
  `SaleEstimate`, `SaleReceipt`, `CreditNote`, `Bill`, `Expense`, `VendorCredit`), `print_on_form` bool;
  unique (`field_id`, `entity_type`).
- `ob_custom_field_values`: `field_id`, `entity_type`, `entity_id`, `value_text` varchar(255), `value_number`
  DECIMAL(20,6), `value_date` date; unique (`field_id`, `entity_type`, `entity_id`); index (`entity_type`,
  `entity_id`) and (`field_id`, `value_text`). Number fields are not money and never feed the GL.
- A field is never deleted, only deactivated: old documents keep showing the value read-only. Values on voided
  documents stay. Deleting a draft document deletes its values (subscriber on the upstream `onDeleted` events).

**API** (`modules/ob/CustomFields`): `GET/POST /api/ob/custom-fields`, `PUT /api/ob/custom-fields/:id`,
`POST /:id/deactivate`, `POST /:id/reactivate`; `GET/PUT /api/ob/custom-field-values/:entityType/:entityId`
(bulk upsert, type-checked: dropdown value must be an option, number parses as decimal, date ISO);
`GET /api/ob/custom-field-values?entity_type=&ids=` (list columns). Errors `CUSTOM_FIELD_NAME_TAKEN`,
`CUSTOM_FIELD_LIMIT`, `CUSTOM_FIELD_TYPE_LOCKED` (type cannot change once values exist), `CUSTOM_FIELD_VALUE_INVALID`,
`CUSTOM_FIELD_NOT_APPLICABLE`.
**Permissions**: define fields = new ability `manage-custom-fields` (admins via manage all); read/write values =
the entity's own view/edit ability (the service checks the ability of the target subject).

**Web**: `/settings/custom-fields` (list + drawer); `CustomFieldsBlock` component used by invoice, estimate, sales
receipt, credit memo, bill, expense, check, vendor credit, customer, vendor and product forms; saves values after
the engine save returns the id (retry banner on failure, form keeps values); optional list columns.

**Acceptance**: define each type; value round-trips on every listed form; dropdown rejects unknown value; type
locked after use; deactivated field still visible read-only on old docs; saving a document with fields changes no GL
rows; Settings "Custom fields" no longer shows unavailable.

**Tests**: Jest unit (value validation per type, target allow-list, limit, type lock); server e2e
`test/ob-custom-fields.e2e-spec.ts` (CRUD, values on invoice + bill + customer, cross-entity rejection, draft delete
removes values, voided doc keeps them); vitest (field drawer model, value parsing/format); Playwright
`e2e/custom-fields.spec.ts` (add "PO number" text field to invoices → enter → reopen → value shown).
**Invariants** (`m74a_`): `m74a_custom_fields_non_posting` (GL row count + TB identical before/after defining
fields and saving values on an invoice and a bill); `m74a_value_roundtrip_types`.

**Upstream files**: `App.module.ts` (register); `Roles/AbilitySchema.ts` (`manage-custom-fields`, as C3 did for
`manage-saved-reports`). PDF "Print on form" needs a PDF template seam: deferred (Q4).

### Implementation notes (4a)

- Decision 3 applies: the "Print on form" flag is stored and editable, but PDFs do not render custom fields yet.
- Only AR1 (non-posting) applies to this slice.
- Value writes on documents use the document edit gate (review finding): inside the write transaction the document
  row is locked, a voided document (A1 `obDocumentVoids` row) refuses the write with `DOCUMENT_VOIDED`, and the
  closing date is applied to the document date through the engine's `TransactionsLockingGuard`, so the A1 override
  headers work as on a document edit. Estimates are row-locked only (not voidable, not date-locked upstream).
  Customers, vendors and products are not gated.
- Web: the block is on the invoice, estimate, bill, expense/check, customer, vendor and product forms. Sales
  receipt, credit memo and vendor credit have no web form yet; the engine accepts their values already. Optional
  list columns (`GET /api/ob/custom-field-values?entity_type=&ids=`) are served but not yet shown in web lists.

## Dev ports (Ops range 5220-5239)

Web dev server 5220, Playwright preview 5221, Mailpit UI 5225 / SMTP 5226 (M7.4e e2e), spare 5227-5239. The API
stays behind the stack proxy on 127.0.0.1:8088; nothing binds to 0.0.0.0.

## Decisions (Ops orchestrator, 2026-12-13)

1. Bill approvals v1: one threshold, one approval step. Self-approval is off by default and an org setting can allow it. Imported historical bills (M1 importer, `source` qbo\*) bypass approval: they were already approved in the source system. Record the bypass reason on the bill.
2. Scheduled reports: recipients are limited to org users plus an admin-managed domain allow-list (empty by default). Any other external address is rejected at save and at send time. Every send goes to an audit log.
3. Printing custom fields on invoice and bill PDFs: deferred to a follow-up. 4a does NOT touch the upstream PDF templates.

## Follow-ups (from the PR #40 review)

- Definitions are readable by every user in the organization: `GET /ob/custom-fields` and `GET /:id` need no
  ability (only names, types and choices). Decide whether to require View on Preferences.
- Type-lock race: `edit` checks the value count and `putValues` reads the field without locking the field row, so a
  concurrent type change and first value write can leave a number field holding text. Fix with `forUpdate()` on the
  field row in both transactions.
- For customers, vendors and products the record existence check runs outside the write transaction, so a
  concurrent delete can leave orphan values. Move the check into the transaction with `forUpdate()`.
- Removing a dropdown choice that existing values use keeps those values (the web shows them as an extra option).
  Refuse the removal or report how many records use the choice.
