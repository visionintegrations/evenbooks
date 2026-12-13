# A1: Void and reversal, closing date with password override

Roadmap A1 (gap rows X3, C6; risk 9).

## Problem

The engine hard-deletes posted documents together with their ledger rows (`DELETE /sale-invoices/{id}` and friends),
and it has no void. Its transactions locking has no password override, and lock overrides are not audited. QuickBooks
users expect **Void**, a **closing date** with an optional password, and an audit trail for both.

## QuickBooks Online behaviour (UX_PARITY_SPEC)

- "More" menu after save: **Copy, Void, Delete** (spec §forms footer, lists §569-582). The glossary (§1001) defines
  Void as "zero a transaction but keep it".
- A voided transaction stays in lists with status **Voided** (spec §309, §573). Its amounts read zero, and it keeps
  its number, date, customer/vendor and lines.
- Account and settings, Advanced, **Close the books** (spec §792): a closing date, and either "Allow changes after
  viewing a warning" or "… after viewing a warning and entering password".

## Decision: zero the document, reverse its ledger rows on the original date

QuickBooks zeroes the voided transaction in its original period. We do the same for the document: header totals and
line amounts go to 0, and the originals are kept in a snapshot. The ledger is handled differently. We **never delete
ledger rows**. Instead we post **reversing rows** that use the same reference and the **same date** as the originals
(debit and credit swapped, note `Voided`). The reasons:

- Every period then reads exactly as QuickBooks shows it (the voided transaction nets to zero in its own period),
  so imported books and tie-outs match.
- The general ledger keeps the original rows plus their reversal. That is the audit trail AGENTS.md rule 1 asks for.
- Zeroing the document is what keeps every engine report that reads documents rather than the ledger correct with
  no upstream edits: A/R and A/P aging, open invoices, contact balances, and sales/purchases by item via inventory
  transactions.
- If an engine path later rewrites a voided document's GL by reference (for example an inventory cost recompute),
  it deletes the originals and reversals together and rewrites from the zeroed document. The result is still zero.

Rejected alternative: reversing on the void date (an accountant's "reverse in the current period"). It would
diverge from QuickBooks period figures, and QuickBooks only allows changes in a closed period with the
closing-date password anyway.

## Document types covered

| Route (void = `POST …/void`) | GL reference        | Posted when    | Lock group | Blocked if (dependants)                                    |
| ---------------------------- | ------------------- | -------------- | ---------- | ---------------------------------------------------------- |
| `sale-invoices/:id`          | SaleInvoice         | `delivered_at` | sales      | payments applied, credits applied, written off             |
| `sale-receipts/:id`          | SaleReceipt         | `closed_at`    | sales      | in a live bank deposit (A5)                                |
| `payments-received/:id`      | PaymentReceive      | always         | sales      | in a live bank deposit (A5); unapplies invoice payments    |
| `credit-notes/:id`           | CreditNote          | `opened_at`    | sales      | refunded or applied to invoices                            |
| `credit-notes/refunds/:id`   | RefundCreditNote    | always         | sales      | (credit note `refunded_amount` decremented)                |
| `bills/:id`                  | Bill                | `opened_at`    | purchases  | payments, vendor credits, landed costs, billed to customer |
| `bill-payments/:id`          | BillPayment         | always         | purchases  | (unapplies: bill `payment_amount` decremented)             |
| `vendor-credits/:id`         | VendorCredit        | `opened_at`    | purchases  | refunded or applied to bills                               |
| `vendor-credits/refunds/:id` | RefundVendorCredit  | always         | purchases  | (vendor credit `refunded_amount` decremented)              |
| `expenses/:id`               | Expense             | `published_at` | financial  | landed cost allocated, billed to customer                  |
| `manual-journals/:id`        | Journal             | `published_at` | financial  |                                                            |
| `banking/transactions/:id`   | CashflowTransaction | `published_at` | financial  | created from a bank-feed line (uncategorize instead)       |
| `inventory-adjustments/:id`  | InventoryAdjustment | `published_at` | financial  |                                                            |

Every type is also blocked when any of its ledger rows sits in a bank reconciliation, or when the document is matched
to a bank-feed line. Undo the reconciliation or the match first.

Payments **unapply** on void, as in QuickBooks: the invoice or bill becomes open again. Invoices and bills with
payments applied must have those payments voided first. That is stricter than QuickBooks, which leaves an unapplied
credit, but it avoids inventing a credit document the engine doesn't have. A5 can relax it.

## Data model (tenant migration `20261213120000_ob_create_voids_and_closing_date`)

- `ob_document_voids`: `id`, `document_type`, `document_id` (unique together), `document_date`, `voided_at`,
  `voided_by`, `reason`, `reversed_entries`, `snapshot` (longtext JSON: the original header, lines and ledger rows).
- `ob_closing_date`: one row: `closing_date`, `mode` (`warn` | `password`), `password_hash` (bcrypt), `updated_by`,
  `updated_at`. The lock itself is the engine's transactions lock (module `all`), so every engine lock guard keeps
  working unchanged.

## API

- `POST /api/<document route>/:id/void` `{reason?}`: `200 {data: void}`. This needs the type's **Delete**
  permission, because void replaces delete. Errors (400, `errors[0].type`): `DOCUMENT_NOT_POSTED`,
  `DOCUMENT_ALREADY_VOIDED`, `DOCUMENT_HAS_DEPENDANTS`, `DOCUMENT_RECONCILED`, `DOCUMENT_MATCHED_TO_BANK`,
  `DOCUMENT_FROM_BANK_FEED`, `VOID_LEDGER_UNBALANCED`, plus the closing-date errors below. A missing document returns
  404 `DOCUMENT_NOT_FOUND`.
- `GET /api/<document route>/:id/void` returns the void record, or 404, and needs the type's **View** permission.
  `GET /api/voids?document_type=&ids=` lists them, filtered to the types the user can view (the web app's "Voided"
  status reads this until the list transformers expose it).
- `GET /api/closing-date` returns `{closing_date, mode, has_password}`.
  `PUT /api/closing-date {closing_date, mode, password?}` sets it. `DELETE /api/closing-date` clears it. Both need
  Preferences/Mutate, and both are audit-logged as `closing_date_set` / `closing_date_cleared`.
- Override, **only** for the closing-date lock: the engine lock that fired must be the `all` lock, its
  `lock_to_date` must equal the stored closing date, and the transaction must be dated on or before it. Module locks
  and locks set through `/transactions-locking` keep the engine's hard `TRANSACTIONS_DATE_LOCKED` error. Using the
  override also needs Preferences/Mutate (QuickBooks: admin only). Without it the request fails with 403
  `CLOSING_DATE_OVERRIDE_FORBIDDEN`, audit-logged as `closing_date_override_denied`. In `warn` mode send header
  `x-closing-date-acknowledge: true`; in `password` mode send `x-closing-date-password: <password>`. Without the
  header the request fails with `CLOSING_DATE_WARNING`, `CLOSING_DATE_PASSWORD_REQUIRED` or
  `CLOSING_DATE_PASSWORD_INVALID`, and the payload carries the closing date so the UI can prompt. Each accepted
  override is audit-logged (`closing_date_override`), and so is each rejected password
  (`closing_date_override_failed`). Both are written outside the business transaction, so they survive a rollback.
- **Hard delete blocked:** `DELETE` (and `bulk-delete`) on a posted document of any type above returns
  `POSTED_DOCUMENT_CANNOT_BE_DELETED` ("Void it instead"). Drafts still delete. `validate-bulk-delete` reports posted
  ids as non-deletable. `bulk-delete` with `skip_undeletable` drops them. Every other write to a voided document
  (edit, deliver, publish, write-off, refund, apply) returns `DOCUMENT_VOIDED`. Internal engine flows such as
  uncategorizing a bank line are not affected, because the block is an HTTP interceptor. The interceptor fails closed:
  a document id or bulk id that is not a plain decimal integer returns 400 `INVALID_DOCUMENT_ID`, and the handler
  receives exactly the normalised ids it checked.

## Worked examples

Invoice INV-1 for 100 on 2026-03-10 (service item, no tax). Posted:

| date  | account                        | debit | credit |
| ----- | ------------------------------ | ----- | ------ |
| 03-10 | Accounts Receivable (Customer) | 100   |        |
| 03-10 | Sales                          |       | 100    |

Void on 2026-04-02. The reversal rows are dated **03-10**, note `Voided`:

| date  | account                        | debit | credit |
| ----- | ------------------------------ | ----- | ------ |
| 03-10 | Accounts Receivable (Customer) |       | 100    |
| 03-10 | Sales                          | 100   |        |

The March P&L and A/R both drop by 100. The customer balance drops by 100. The invoice reads `balance 0` and its
lines read `rate 0`. The trial balance still balances (200 = 200 in the GL detail).

Payment PR-1 of 60 on 03-15 against INV-2 (Dr Bank 60 / Cr A/R 60). Void: Dr A/R 60 / Cr Bank 60 on 03-15, and
INV-2 `payment_amount` goes 60 → 0, so INV-2 is open again for its full amount.

Cost rows (`costable`: invoice COGS/Inventory, and the cash-basis cost rows a payment writes) are reversed like any
other row, and the reversal keeps `costable`. This is safe with the engine's cost recompute: it deletes every
costable row from a date onward, which removes an original and its reversal (same date) together, then rewrites from
the zeroed documents. So the voided document nets to zero both before and after any recompute. For an inventory
invoice the inventory transactions are also removed through the engine service, which re-runs the cost job; stock
returns. For a payment, the cash-basis COGS it recognised is gone immediately (live invariant: cash-basis COGS
returns to its pre-payment value).

## Edge cases

- A document dated in a closed period needs the override, exactly like an edit.
- Voiding twice returns `DOCUMENT_ALREADY_VOIDED`. Voiding a draft returns `DOCUMENT_NOT_POSTED`; delete the draft instead.
- A reversal that doesn't balance (corrupt GL) aborts with `VOID_LEDGER_UNBALANCED`. Nothing is written, because
  everything runs in one transaction.
- Multi-currency: reversal rows copy the original currency and exchange rate.
- Tracking categories on ledger rows are copied onto the reversal rows, so class/location reports net to zero.
- The engine's own lock endpoints (`PUT /transactions-locking/lock|cancel-lock|unlock-partial|cancel-unlock-partial`)
  had no permission check. An `ob` interceptor keyed on the route now requires Preferences/Mutate and audit-logs each
  change (`transactions_locking_*`) and each denial. If one of them moves the `all` lock date away from the stored
  closing date, the override stops applying until `/closing-date` is set again.
- The override checks Preferences/Mutate before it looks at any password, and a user without it gets the same
  `CLOSING_DATE_OVERRIDE_FORBIDDEN` whatever was sent, so the error is not a password oracle. Wrong passwords are
  limited per tenant and user: 5 failures in 15 minutes return `CLOSING_DATE_PASSWORD_LOCKED` (429) until the window
  expires (Redis, with an in-memory fallback). Failures, lockouts and denials are audit-logged.
- Setting or clearing the closing date writes the `ob_closing_date` row and the engine's lock settings in one
  database transaction.
- Void-vs-edit race: an `ob` subscriber on each engine `onEditing` event locks the document row (FOR UPDATE, the same
  lock the void takes) inside the edit transaction and rejects the edit with `DOCUMENT_VOIDED` if a void exists.
- Bills: a void is blocked while landed cost from another bill or expense is allocated to the bill
  (`bill_located_costs.bill_id`) or while this bill's landed cost is allocated elsewhere (`allocated_cost_amount`).
  An unallocated landed-cost line does not block the void.
- A5 bank deposits: a payment or closed receipt held by a live deposit line (`ob_bank_deposit_lines.active_source_key`)
  cannot be voided (`DOCUMENT_HAS_DEPENDANTS`); void the deposit first. Deleting one is refused by the posted-delete
  guard (`POSTED_DOCUMENT_CANNOT_BE_DELETED`) before A5's `TRANSACTION_DEPOSITED` check runs.

## Test plan

- Jest (colocated): the reversal builder (swap, same date, costable rows reversed and kept costable, tracking categories, balance check),
  the descriptor table (posted predicates, dependants), the override decision (modes, headers, bcrypt), and the
  delete/void route matcher.
- `accounting_invariants.py` `# --- A1 ---` section, run against the live stack:
  - void INV-1002: the P&L, A/R and trial balance figures drop by exactly its amount, and its ledger rows net to zero
  - deleting a posted invoice is refused
  - void a payment, and the invoice is open again
  - set a password closing date: a backdated write fails without the password, succeeds with it, and an
    override row appears in the audit log
  - the invoice void appears in the audit log
  - pay an inventory invoice and void the payment: cash-basis COGS returns to its pre-payment value

## Upstream files touched

- `TransactionsLocking/guards/TransactionsLockingGuard.ts`: an optional hook, consulted before the lock error is
  thrown (about 6 lines).
- `App/App.module.ts`: registers the two `ob` modules.
- `e2e/expenses.spec.ts`: the delete test now deletes a draft, because posted expenses can no longer be deleted.
