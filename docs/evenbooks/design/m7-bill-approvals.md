# M7.4b Bill approvals

Copied from the M7 item 4 design (`design-drafts/m7-item4.md`): the shared context, the accounting rules, the M7.4b
slice and the binding decisions. Only M7.4b is implemented here; AR1 and AR5-AR7 belong to the other slices.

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

## M7.4b Bill approvals

**Familiar flow.** Settings → Expenses → **Bill approval**: on/off, "Bills of this amount or more need approval"
(base currency), approvers = users with the **Approve bills** permission, "Let the person who entered a bill approve
it" (default off). On the bill form, when approvals apply, the primary button becomes **Save and submit for
approval**; the bill shows a status chip **Pending approval** / **Approved** / **Rejected** and an approval history
in the activity panel. Approvers see a banner with **Approve** and **Reject** (reason required). Bills list gets a
**Pending approval** status filter and a "Bills to approve" count; the Pay bills screen lists only open bills.

**Data model** (tenant migration `2026xxxx_ob_bill_approvals`):

- `ob_bill_approvals`: `id`, `bill_id` (indexed, **no FK cascade**), `status` enum(`pending`,`approved`,`rejected`,
  `withdrawn`), `amount` DECIMAL(13,3) (bill total at request), `currency_code`, `base_amount` DECIMAL(13,3),
  `requested_by`, `requested_at`, `decided_by`, `decided_at`, `note` varchar(500), timestamps. Append-only; the
  latest row is current. One `pending` row per bill, enforced with `SELECT … FOR UPDATE` on the bill row.
- Settings group `ob_bill_approval`: `enabled`, `threshold` (decimal string), `allow_self_approval`.

**Engine** (`modules/ob/BillApprovals`): subscriber `BillApprovalGate` on

- `bill.onCreating`: `billDTO.open` and base total ≥ threshold → `BILL_APPROVAL_REQUIRED` (the web saves as draft,
  then submits);
- `bill.onEditing`: draft → open needs a matching approval; an already open bill edited above its approved amount
  and the threshold → `BILL_APPROVAL_REQUIRED` unless the actor may approve, in which case an `approved` row is
  appended in the same transaction (an open bill cannot be un-posted upstream);
- `bill.onOpening`: requires latest row `approved` with `amount` ≥ current total.
  `approve` = lock bill, check row pending + permission + self-approval rule, append `approved`, call
  `OpenBillService.openBill` (GL via the upstream subscriber) in one transaction. B4 recurring bills and the M1
  importer: recurring creates the bill as draft + pending (no error); the importer bypasses the gate for historical
  bills via a request-context flag, audit-logged (Q2).

**API**: `GET/PUT /api/ob/bill-approvals/settings`; `GET /api/ob/bill-approvals?status=pending`;
`POST /api/ob/bills/:id/submit-for-approval`, `/approve` `{note?}`, `/reject` `{note}`, `/withdraw`;
`GET /api/ob/bills/:id/approvals`. Errors `BILL_APPROVAL_REQUIRED`, `BILL_APPROVAL_NOT_PENDING`,
`BILL_APPROVAL_SELF_FORBIDDEN`, `BILL_APPROVAL_FORBIDDEN`, `BILL_NOT_DRAFT`.
**Permissions**: new `Approve` action on `AbilitySubject.Bill` ("Approve bills" in the role editor).

**Accounting example**: threshold 1,000.00. Bill B-7 for 2,500.00 saved → draft, pending: no GL, A/P unchanged.
Approve → `opened_at` set, Dr Office expense 2,500.00 / Cr A/P 2,500.00. Bill B-8 for 400.00 posts on save as today.

**Acceptance**: AR2-AR4 hold; payments and vendor credits cannot be applied to a pending bill; double-click approve
opens once; turning approvals off leaves pending bills as drafts (user opens them normally); history survives draft
deletion.

**Tests**: Jest unit (gate decision table: threshold edges `=`, FX base amount, edit above approved, self-approval);
e2e `test/ob-bill-approvals.e2e-spec.ts` (create over threshold with `open:true` → 400; draft+submit → no GL; approve
→ balanced GL once; `Promise.all` × 5 approves → one open; reject; recurring bill → pending; bill payment on pending
→ refused; non-approver → 403); vitest (status chip mapping, button label rule); Playwright `e2e/bill-approval.spec.ts`
(enter bill over threshold → pending → approver approves → appears in Pay bills).
**Invariants** (`m74b_`): `m74b_pending_bill_posts_nothing` (no GL rows for the bill, A/P aging and Unpaid Bills
unchanged); `m74b_approve_posts_once_balanced`; `m74b_concurrent_approve_single_post`; `m74b_reject_posts_nothing`.

**Upstream files**: `App.module.ts`; `Roles/AbilitySchema.ts` and `Bills/Bills.types.ts` (`BillAction.Approve`).

## Dev ports (Ops range 5220-5239)

Web dev server 5220, Playwright preview 5221, Mailpit UI 5225 / SMTP 5226 (M7.4e e2e), spare 5227-5239. The API
stays behind the stack proxy on 127.0.0.1:8088; nothing binds to 0.0.0.0.

## Risks

- **Two-call save for custom field values** is not atomic with the document. Values are non-financial, the form
  retries, and an orphan value is harmless, but a later engine DTO seam (`custom_fields` passthrough) would fix it.
- **Approval gate depends on upstream event order** (`onCreating` after DTO transform, `onOpening` before
  `opened_at`). An upstream sync that moves GL writing out of subscribers would bypass it; the e2e test is the guard.
- **Builder query cost** on large ledgers: row cap, timeout, indexed columns only for filters; measure on the
  invariants seed ×50.
- **Scheduled email is a data-exfiltration path** (any address, recurring). Audit-log every create/edit/send.
- Upstream `budget_entries` rewrite: a classic-UI edit would desync our lines; the classic UI is going away, and
  `m74c_budget_rollup_matches_entries` detects it.

## Decisions (Ops orchestrator, 2026-12-13)

1. Bill approvals v1: one threshold, one approval step. Self-approval is off by default and an org setting can allow it. Imported historical bills (M1 importer, `source` qbo\*) bypass approval: they were already approved in the source system. Record the bypass reason on the bill.
2. Scheduled reports: recipients are limited to org users plus an admin-managed domain allow-list (empty by default). Any other external address is rejected at save and at send time. Every send goes to an audit log.
3. Printing custom fields on invoice and bill PDFs: deferred to a follow-up. 4a does NOT touch the upstream PDF templates.

## Implementation notes (M7.4b as built)

- Decision 1 applied: one threshold, one approval step, `allow_self_approval` off by default.
- **Import bypass (narrowed after security review, 2026-12-14; narrowed again for PR #54).** Bills the M1 QuickBooks importer
  (`source` `qbo` / `qbo-*`) _creates_ bypass the gate only when the importing user holds the ability that changes
  the approval settings (Preferences.Mutate, the one `PUT /ob/bill-approvals/settings` needs, or full admin). Those
  users could switch approvals off anyway, so the bypass gives them nothing new. The Approve bills ability alone is
  **not** enough. The bypass also applies only to bills dated on or before the company's **stored** conversion date (the date of the M2
  qbo\* opening-balance journal, from the same table `TieOutService.conversionDate()` reads, but the EARLIEST such
  journal date, capped at today: a future date gives no bypass). The cutoff never comes from
  the request; with no stored conversion date there is no bypass. With approvals on, every bypassed bill, whatever
  its amount, gets an `ob_bill_approvals` row with status `bypassed`, `requested_by` / `decided_by` = the importing
  user's id and the note `Imported from <source> by user <id>`.
- **Accepted risk (2026-12-14):** the opening journal's date (the bypass cutoff) is editable ledger data, not a
  write-once setting, because editing it needs the manual-journal edit ability, is audited, and is subject to the
  closing-date guard. Otherwise
  the imported bill goes through normal approval: it is saved as a draft and submitted (pending), not refused.
  Edits of existing bills never bypass (`ImportedBillsService`).
- **Approval scope.** Every row stores the bill's vendor, currency, total and base-currency total. An approval
  authorizes posting only for the same vendor and currency, for a base total no larger than the approved
  `base_amount` and for a bill-currency total no larger than the approved `amount`. Changing the vendor or currency
  of a posted bill, or raising either total above what was approved, needs re-approval.
- **Client exchange rate.** Upstream takes `exchange_rate` from the request (it only checks it is positive). A bill in
  the org's base currency is therefore measured at rate 1 whatever rate was sent, and the threshold is applied to the
  larger of the base total and the bill-currency total, so a rate below 1 can't shrink a bill under it. Bills in
  currencies worth less than the base currency reach the threshold sooner (accepted, conservative).
- **Approval bound to content.** Editing a bill whose request is pending appends `withdrawn` (even with approvals
  off), so it must be resubmitted. `approve` re-checks, with the bill row locked, that the bill's total, base total,
  vendor and currency equal the pending row (`BILL_APPROVAL_STALE`, 409, otherwise). The engine stores the last
  editor in `bills.user_id`, so the last editor counts as a self-approver, like the submitter and the original
  creator (from the bill's `created` row in `audit_logs`, written in the same transaction as the bill).
- `approve` locks the bill row (`FOR UPDATE`), appends `approved` (amount = the bill total at decision time),
  runs the closing-date / transactions-locking guard for the bill date, then calls `OpenBillService.openBill`
  with the same transaction. A second approve on an already approved, open bill returns the current state
  (`already_approved: true`) and posts nothing (double-click / concurrent approve are idempotent).
- Upstream `OpenBillService.openBill` gained an optional `trx` argument (the git history) so the open joins the
  approval transaction. The gate also runs the purchases transactions-locking guard on `bill.onOpening`, which
  upstream does not check, so opening a draft dated inside a closed period is refused for every caller.
- Bill payments and vendor credits already refuse bills that are not open (`BILLS_NOT_OPENED_YET`); pending bills
  are drafts, so they are covered. Draft bills are also already excluded from A/P aging, Unpaid bills and the GL.
- Turning approvals off leaves pending bills as drafts; the gate stops checking, so they open normally.
- **Every create path is gated** (fixed after the live invariants, 2026-12-14). The gate projects the DTO
  through the real `Bill` model; the DTO usually omits `discount` / `adjustment`, which made the model's
  `total` NaN and read as 0, so open creates and edits above the approved amount slipped through. The
  projection now defaults both to 0, and `billTotals` fails closed (a non-finite total reads as larger than
  any threshold or approved amount). API create, the bills importer and the M1 importer all go through
  `CreateBill` → `bill.onCreating`.
- **B4 recurring bills** over the threshold are created as draft + pending, no error: the B4 creator emits
  `ob.recurring.preparing` with the validated DTO before the engine create; the gate sets `open = false`
  and, on `bill.onCreated`, appends a `pending` row requested by the template's creator (so self-approval
  rules apply to them).
- Not in this slice: approval e-mail notices.
- **Open race closed (PR #54 review).** Upstream `OpenBillService` reads the bill before its transaction and without
  a lock. The gate's `bill.onOpening` therefore re-reads the bill row `FOR UPDATE` inside the transaction and gates on
  that row. It refuses a bill that was opened or deleted in the meantime. A concurrent PUT that raises a draft's
  amount can no longer slip through a `PATCH /bills/:id/open`. No upstream edit.
- **Totals that can't be stored.** If a bill total is not a finite number, or is beyond DECIMAL(13,3), any approval
  write is refused with `BILL_APPROVAL_AMOUNT_INVALID` (400) before the write, instead of returning a 500. The gate
  comparisons still fail closed.
- **Web.** If saving the draft works but submitting it fails, the form opens the saved bill and shows the submit
  error, so a retry doesn't create a duplicate. The form's threshold check uses the bill-currency total. The engine
  decides on the base total: a `BILL_APPROVAL_REQUIRED` answer falls back to save-and-submit.
- **Accepted risk:** self-approval tracks the creator, the last editor and the submitter, so two users working
  together can still get around it (intermediate editors are not tracked). Bills created before audit logging have no
  creator row and fall back to the last editor. Accepted as two-person collusion or a low-risk edge.
- **Finding:** Preferences.Mutate (approval settings, import bypass) is not on the predefined Staff role. Admin has it
  through "manage all", and an admin can grant it to a custom role. By default only admins hold it.
- **Follow-up:** the web `saveBillForApproval` skips the sample-data `ds()` seam. That's harmless today because
  approvals are disabled on sample data.
