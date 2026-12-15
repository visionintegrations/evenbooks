# C1 follow-up: undo actions reverse the ledger instead of deleting it

Status: built. PR 1: uncategorize + unmatch. PR 2: cancel write-off + landed-cost removal.

## Problem

AGENTS.md rule 1: posted entries are voided or reversed, never hard-deleted. A1 (`modules/ob/Void`) did this for
document deletes, and C1 did it for bank-feed postings (`BankFeedUncategorize.subscriber.ts`). Four engine
actions still removed ledger rows, or left the books wrong after an undo:

| #   | Action (route)                                                                                                                                                  | Engine path                                                                                                                                                               | What it removed                                                                                                                                                                                                                                                  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Uncategorize: `DELETE /banking/categorize/:id`, `DELETE /banking/categorize/bulk`, and `POST /ob/bank-feed/transactions/:id/undo` on an engine-categorized line | `UncategorizeBankTransactionService.uncategorize` → `DeleteCashflowTransactionOnUncategorizeSubscriber` → `DeleteCashflowTransaction` → `ledgerStorage.deleteByReference` | The `cashflow_transactions` row, its lines and every `CashflowTransaction` GL row. The A1 void could not help: it refuses these documents with `DOCUMENT_FROM_BANK_FEED`.                                                                                        |
| 2   | Cancel write-off: `POST /sale-invoices/:id/cancel-writeoff`                                                                                                     | `WriteoffSaleInvoice.cancelWrittenoff` → `SaleInvoiceWriteoffSubscriber.revertJournalEntriesOnce`                                                                         | All `InvoiceWriteOff` GL rows of the invoice.                                                                                                                                                                                                                    |
| 3   | Delete landed cost: `DELETE /landed-cost/:allocatedLandedCostId`                                                                                                | `RevertAllocatedLandedCost.deleteAllocatedLandedCost` → `LandedCostGLEntriesSubscriber` and friends                                                                       | Every `LandedCost` GL row and the `LandedCost` inventory transactions. No transactions-lock check runs.                                                                                                                                                          |
| 4   | Unmatch: `PATCH /banking/matching/unmatch/:uncategorizedTransactionId` (also the bank-feed Undo on a matched line)                                              | `UnmatchMatchedBankTransaction` deletes the `matched_bank_transactions` link rows                                                                                         | No GL rows, but a match to an invoice or bill makes the engine create a payment. Unmatch left that payment posted, so the invoice stayed paid and the bank stayed debited while the line went back to For review. Categorizing it again counted the money twice. |

## What the user sees

- **Undo of a categorized line:** the line goes back to **For review**. The transaction it created stays in the
  books as **Voided** (zero amount, original number and date). The general ledger keeps the original rows plus a
  same-date reversal. The bank register and every report net to zero for it, exactly like an A1 void.
  Categorizing the line again creates a new transaction.
- **Undo of a match:** the line goes back to For review. A document the user matched directly (payment, expense,
  journal, deposit, credit-card credit) stays as it was. A payment that the match itself created for an invoice
  or bill is **voided**, so the invoice or bill is open again. When several lines were matched together to one
  invoice or bill, the engine created one payment for all of them: undoing any one line undoes the whole group,
  so every line of it goes back to For review and the payment is voided once. If that payment was later edited
  to pay other invoices or bills too, the void un-applies all of them, so they are open again as well.
- **Cancel write-off:** the invoice is open again for the written-off balance, as before. The write-off rows stay
  in the GL with a reversal on the write-off date. Writing off again posts a fresh pair; cancelling it again
  reverses only that pair.
- **Remove landed cost:** the allocation disappears from the bill's landed-cost list and the cost can be
  allocated again, as before. The allocation's GL rows stay with a reversal on the target bill's date. Removing
  an allocation on a bill dated on or before the closing date now needs the closing-date override.

## Design (PR 1, built)

Both changes reuse A1 `VoidDocumentService.voidDocument`: lock the document and its GL rows, check the closing
date (with the password override hook), refuse reconciled rows, post the reversal (`buildVoidReversal`), zero the
document, unapply payments, write an `ob_document_voids` row with a snapshot and an audit-log `voided` entry, all
in the caller's transaction.

`voidDocument` takes a new options argument, `{ fromBankFeedUndo: true }`, used only by the uncategorize path. It
skips the descriptor's `dependants` check and the bank-feed origin check (both only say "uncategorize instead"),
keeps the matched check, and refuses a reconciled row with the engine's `BANK_RECONCILIATION_TRANSACTION_LOCKED`
code and message and a transaction another line matched (a transfer) with the engine's
`CANNOT_DELETE_TRANSACTION_MATCHED` code, so the uncategorize routes answer exactly as before.

`modules/ob/BankFeed/UndoReversal.subscriber.ts` (helpers in `undoReversal.utils.ts`):

1. **Uncategorize** (`cashflow.onTransactionUncategorizing`): for each distinct `CashflowTransaction` the lines
   point at, void it with `fromBankFeedUndo`, then clear `cashflow_transactions.uncategorized_transaction_id` (the
   void snapshot keeps the original value). That keeps the engine's `categorized` query modifiers and a later
   re-categorize to one live document per line. The engine's `DeleteCashflowTransactionOnUncategorizeSubscriber`
   is no longer registered in `BankingTransactions.module.ts` (one upstream edit; the file stays). Bank-feed
   postings keep their own subscriber.
2. **Unmatch** (`bankMatch.onUnmatching`): read the line's match rows. A `PaymentReceive` row whose entries pay a
   `SaleInvoice` also matched to the line, or a `BillPayment` row paying a matched `Bill`, is a payment the match
   created. The subscriber removes the line's link rows first (the engine deletes them right after the event
   anyway). If other lines still link to a created payment (a multi-line match), it unmatches each of them with
   the engine's `UnmatchMatchedBankTransaction` in the same transaction (their own events run, so counters and
   the audit log stay right), then voids the payment once through A1. Leaving a partner line matched would
   leave the payment posted while this line went back to For review, and categorizing it again would count the
   money twice. The A1 unapply re-opens the invoice or bill (every document the payment pays). A directly
   matched document is not touched. No upstream edit.

**Locks and the closing date.** Each reversal is dated like its original, so an undo in a closed period needs the
closing-date override, the same as before for uncategorize. Unmatching an invoice or bill match in a closed period
now needs it too (the payment void checks the payment date): intended. **Permissions are unchanged.**

**Reports and the register** need no change. Voided rows are ordinary GL rows that net to zero by reference.

## Data, migration and API

- No migration. `ob_document_voids` already exists.
- No route or response changes. New refusals possible on unmatch: the closing-date errors,
  `DOCUMENT_HAS_DEPENDANTS` if the created payment was since put in a bank deposit, and `DOCUMENT_RECONCILED`
  when unmatching a line whose created payment is in a bank reconciliation. A refusal rolls back the whole
  unmatch, group lines included.
- Existing data: earlier uncategorize actions left no rows to repair. No backfill.

## Tests

- Jest unit: `undoReversal.utils.spec.ts` (cashflow ids per line, match-created payment detection, guard codes by
  caller) and `UndoReversal.subscriber.spec.ts` (void call and link clearing; created payment voided, shared
  group unmatched and its payment voided once, direct match untouched).
- Jest e2e `test/ob-undo-reversal.e2e-spec.ts`: categorize → uncategorize keeps the 2 GL rows plus 2 reversal
  rows netting to zero, bank back to 0, trial balance balances, line in For review, document reads Voided;
  bulk uncategorize then re-categorize posts a new document and moves the bank once; the bank-feed Undo voids the
  same way; a reconciled line refuses with `BANK_RECONCILIATION_TRANSACTION_LOCKED`; invoice match → unmatch voids
  the created payment and re-opens the invoice; unmatching one line of a two-line match returns both lines to
  For review and voids the shared payment once; bill match → unmatch voids the created bill payment and
  re-opens the bill; a direct expense match is untouched.
- `scripts/evenbooks/accounting_invariants.py`, section `C1u`: no GL row of the undone `CashflowTransaction` or
  `PaymentReceive` disappears, each nets to zero, bank and invoice due return to their pre-action values, the
  trial balance balances, and re-categorize / re-match move the bank once; a two-line match unmatched from one
  line puts both lines back in For review and voids the payment once.

## Design (PR 2, built)

**Shared helper.** `modules/ob/Void/LedgerReversal.service.ts`, `reverseOpenRows(referenceType, referenceId, trx,
{ lockGroup })`, with the pure builder `buildOpenRowsReversal` in `LedgerReversal.ts`. It locks the reference's GL
rows (`FOR UPDATE`), nets them per (account, contact, date, currency, rate, branch, project, item, basis, cost flag,
tracking) in fixed point and builds the negation of every non-zero net through A1 `buildVoidReversal` (note
`Voided`, same date). Nets already at zero post nothing, so write-off → cancel → write-off → cancel reverses only
the open pair. Before posting it checks the closing date / transactions lock on every reversal date (override
hook applies), refuses a matched or reconciled row (`DOCUMENT_MATCHED_TO_BANK`, `DOCUMENT_RECONCILED`; neither
can happen for these two references today) and refuses an unbalanced reversal (`VOID_LEDGER_UNBALANCED`).

`modules/ob/Void/UndoActionReversal.subscriber.ts` (registered in `ObVoidModule`):

1. **Cancel write-off** (`saleInvoice.onWrittenoffCanceled`): `reverseOpenRows('InvoiceWriteOff', invoiceId,
{ lockGroup: Sales })`. The engine still checks the lock on the write-off date first and resets
   `writtenoff_amount` / `writtenoff_at` as before; its audit entry `writtenoff_canceled` is unchanged. No
   `ob_document_voids` row: a write-off can repeat, so the GL rows and the audit log carry the history. Upstream
   edit: the `revertJournalEntriesOnce` handler is removed from `SaleInvoiceWriteoffSubscriber`.
2. **Remove landed cost** (`billLandedCostEvents.onDeleted`): checks the closing date / transactions lock
   (Purchases) on the target bill's date (new: the engine had no check), then `reverseOpenRows('LandedCost', id,
{ lockGroup: Purchases })`, then writes an audit entry `landed_cost_removed` on the bill (landed-cost id,
   amount, source, reversed rows). Upstream edit: `revertGLEntriesOnceLandedCostDeleted` is removed from
   `LandedCostGLEntriesSubscriber`. Unchanged engine behaviour: the allocation rows are deleted (allocation
   metadata, not ledger), the source's `allocated_cost_amount` is decremented, and the `LandedCost` inventory
   transactions are removed, which schedules the item cost job as before, so the inventory valuation goes back
   to its value before the allocation. The `LandedCost` GL rows are not cost rows, so the cost job never touches
   them or their reversal. A refusal rolls back the whole removal. Deviation from the plan: no
   `ob_document_voids` row (`LandedCost` is not a void document type; adding it would expose it in
   `GET /api/voids` and the web's type lists). The audit entry records the removal instead.

**Data, migration and API (PR 2).** No migration. No route, response or permission change. New refusal on
`DELETE /landed-cost/:id`: the closing-date errors. `BILL_HAS_ASSOCIATED_LANDED_COSTS` is untouched. Earlier
cancels and removals left no rows to repair.

**Tests (PR 2).** Jest unit `LedgerReversal.spec.ts` (single pair, already-zero, repeated cycle, per-item and
tracking netting, fixed point, cost flag) and `UndoActionReversal.subscriber.spec.ts` (calls and lock groups, the
closed-period refusal before any reversal, and a tripwire that the two removed upstream handlers stay removed).
Jest e2e `test/ob-undo-reversal-2.e2e-spec.ts`: write-off → cancel keeps 2 rows + 2 same-date reversal rows, net
zero, due restored, trial balance balances; a second cycle gives 8 rows, net zero; cancel in a closed period
refused and accepted with the override; landed-cost removal keeps 2 rows + reversal, inventory account and source
allocation back, bill voidable again; removal in a closed period refused and accepted with the override.
`test/bill-landed-costs.e2e-spec.ts` now asserts the kept and reversed rows. Invariants subsection `C1u-2`:
write-off cycle twice (rows kept, net zero, due and trial balance unchanged), landed-cost removal (rows kept, net
zero, inventory account, item valuation and source allocation back), closed-period refusal and password override.

## Risks and open questions

- Subscriber removal means a future upstream sync could re-add GL deletion silently. The invariants "no rows
  disappear" checks and the PR 2 unit tripwire catch it.
- `SaleInvoiceWriteoffGLStorage.revertInvoiceWriteoffEntries` / `rewriteInvoiceWriteoffEntries` and
  `LandedCostGLEntriesService.revertLandedCostGLEntries` still exist upstream with no Evenbooks caller.
- The engine's unrouted `categorizeTransactionAsExpenseType` (ref type `Expense`) is left as it is.
- Clearing `uncategorized_transaction_id` on the voided cashflow transaction is the one change to an engine
  column's meaning; the alternative (filter voided documents in the read model) was not needed.
