# P4: credits and paid-at-sale forms (credit memo, sales receipt, refund receipt, vendor credit)

Status: design, 2026-12-14, against `main` at `ebb7cc057`; revised after review the same day. Owner: Team Sales (M8 web
parity slice P4, after M7e).
Gaps closed: G7 credit memo, G8 sales receipt, G13 refund receipt, G10 vendor credit (`design/m8-web-parity.md`).
Builds on A1 void and closing date, A2 Class/Location, A5 undeposited funds and customer credits, C2 sales tax, B4
recurring. Proposed as **four sequential PRs**, P4a to P4d (see "PR split"); P4c and P4d may merge into one if small.

## Purpose

A QuickBooks Online user records a sale paid on the spot, a credit to a customer, money handed back to a customer,
and a credit from a supplier. The engine has most of the documents, but the web app opens a placeholder for all four
"+ New" entries, Receive payment cannot use credits, and Pay bills cannot use vendor credits. Three engine problems
also block parity: sales receipts and credit memos post **no sales tax**; a refund receipt has no document of its
own (today it would be two browser calls that can half-succeed); and **remaining credit is computed from the
pre-discount subtotal**, so a discounted credit memo or vendor credit can be applied or refunded beyond what it
posted to A/R or A/P (D9, a live correctness bug).

## Starting point: what the engine has and what is missing

| Gap | Engine today (upstream + Evenbooks)                                                                                                                                                                                                                                                                                                                                                                                                                  | Missing                                                                                                                                                                                                  |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G8  | `/sale-receipts` CRUD + `:id/close` (`modules/SaleReceipts/`); GL `SaleReceipt` (`ledger/SaleReceiptGL.ts`: Dr deposit account / Cr income per line, discount, adjustment) + cost GL for inventory; A1 void (registry type `SaleReceipt`, blocked while in a bank deposit); A5 lists closed receipts to Undeposited Funds (UF) as deposit sources; A2 line tags reach the ledger; B4 recurring type `sales_receipt`; custom fields; search           | **Sales tax**: the DTO transformer never attaches tax rates and the GL has no tax line (`c2-sales-tax.md` "Engine gap"); payment method; every web screen                                                |
| G7  | `/credit-notes` CRUD + `:id/open`; GL `CreditNote` (Dr income per line / Cr A/R `totalLocal`); apply to invoices `POST /credit-notes/:id/apply-invoices` (non-posting, rows locked `FOR UPDATE`), unapply `DELETE /credit-notes/applied-invoices/:id`; refunds `POST /credit-notes/:id/refunds` (GL `RefundCreditNote`: Dr A/R / Cr from-account); A1 void of both (credit note blocked while applied or refunded); A2; B4 `credit_memo`; statements | **Sales tax** (same gap as receipts); **remaining credit on the total** (D9); applying credits **together with** a payment in one transaction; a refund account-type check (upstream's is commented out) |
| G13 | Only the credit note + refund pair above. No refund-receipt document type                                                                                                                                                                                                                                                                                                                                                                            | One atomic document (credit and refund, both or neither), its own list identity, guards so its halves cannot be changed separately, payment method and check no.; web screen                             |
| G10 | `/vendor-credits` CRUD + `:id/open`; GL `VendorCredit` (Dr A/P `totalLocal` / Cr item cost, inventory or line `cost_account_id`; description-only "category" lines accepted as on bills); apply `POST /vendor-credits/:id/apply-to-bills` (non-posting, locked), unapply; refund `POST /vendor-credits/:id/refund` (GL `RefundVendorCredit`: Dr deposit account / Cr A/P); A1 void of both; A2; B4 `vendor_credit`                                   | **Remaining credit on the total** (D9); applying vendor credits **together with** bill payments in one transaction (Pay bills); refund account guard (D6); every web screen                              |

Web today: "+ New" Credit memo, Sales receipt, Refund receipt and Vendor credit open `PlaceholderPage`
(`app/new-menu.ts`); All sales / All expenses list none of these types; `features/transactions/use-open-txn.ts` has no
case for them; Receive payment and Pay bills have no credits; no web form has a Void action yet.

## Decisions

### D1. Sales tax on sales receipts and credit memos is posted by the engine (upstream edit, unavoidable) [P4a]

Mirror the invoice exactly, so every rule (rate lookup, inclusive/exclusive, rounding, the discount-order caveat in
`KNOWN_ISSUES.md`) is the same on all sales forms:

- DTO transformers call `ItemEntriesTaxTransactions.assocTaxAmountWithheldFromEntries` (as
  `CommandSaleInvoiceDTOTransformer` does) and accept `isInclusiveTax`.
- Models get `taxAmountWithheld`, `isInclusiveTax`, and `total`/`totalLocal` include exclusive tax the way
  `SaleInvoice.total` does. `amount` (subtotal) keeps its meaning, so existing receipts and credit notes with no tax
  rate keep the same totals and GL.
- GL builders add one tax line per taxed item entry, tagged `taxRateId` and the line's tracking categories:
  **Cr Sales Tax Payable** on a receipt, **Dr Sales Tax Payable** on a credit note. Item lines already post
  `totalExcludingTax`, so the document stays balanced. Line tax is computed unrounded but stored at 2 decimals
  (`tax_amount_withheld`), so the tax rows use the same rounded per-line figure that the total uses; an odd-cent,
  multi-line, inclusive-tax test pins that the document still balances.
- `RefundCreditNoteCashGL` (cash basis) adds the tax share by the same `refundRatio` it uses for income lines.
- C2's liability report already reads every Sales Tax Payable row by `tax_rate_id` except its own payment/adjustment
  types, so receipt tax adds to what is owed and credit-memo tax reduces it with no report change.
- C2's tax return lock (`ob/SalesTax/SalesTaxPeriodLock*`, Evenbooks-owned) is extended to receipts and credit notes:
  create, edit, delete, void, and credit-note refunds.
- `ob/Search` lists receipts and credit notes with `amountCol: 'amount'` (the pre-tax, pre-discount subtotal). P4a
  changes both to the document total (a SQL expression matching the model's `total`), so search shows what was
  charged or credited.

_Why:_ the parity acceptance says sales tax works on these forms as on invoices, and a refund that never reduces tax
owed is wrong for US sales tax. Tax cannot be added from `ob/` alone: the document total that hits the deposit
account or A/R is computed in the upstream model and transformer.

### D9. Remaining credit is the posted total, not the subtotal (correctness bug fix, upstream edit) [P4a]

Today `CreditNote.creditsRemaining` is `max(amount - refundedAmount - invoicesAmount, 0)` (`CreditNote.ts:202`) and
`VendorCredit.creditsRemaining` is `max(amount - refundedAmount - invoicedAmount, 0)` (`VendorCredit.ts:277`). `amount`
is the line subtotal; the A/R or A/P row the GL posts is `totalLocal` = (`amount` − header discount + adjustment) ×
rate (`CreditNoteAccrualGL.ts:96`, `VendorCreditAccrualGL.ts:84`). So:

- a credit memo of 100 with a 10 discount posts A/R −90 but allows 100 to be applied or refunded (**over-apply**);
- a negative adjustment does the same; a positive adjustment under-states what can be used (blocks legitimate use);
- once D1 lands, a 100 + 8 tax credit memo would have 100 remaining, so the refund receipt's full refund of 108
  fails with `CREDIT_NOTE_HAS_NO_REMAINING_AMOUNT`.

Fix, on both models, in one place each:

- Getter: `creditsRemaining = max(total − refunded − applied, 0)` in the document currency (the same currency as
  `refunded_amount` / `invoices_amount` / `invoiced_amount`), rounded to 2 decimals.
- SQL modifiers `open`, `closed` and the status sort (`CreditNote.ts:235-283`, `VendorCredit.ts:155-204`) compare
  against one shared SQL expression for the total: `AMOUNT − (CASE DISCOUNT_TYPE WHEN 'percentage' THEN AMOUNT ×
COALESCE(DISCOUNT,0)/100 ELSE COALESCE(DISCOUNT,0) END) + COALESCE(ADJUSTMENT,0) + (exclusive TAX_AMOUNT_WITHHELD,
credit notes only)`, rounded to 2. `closed` becomes `used >= total` (not `=`), so an already over-applied row still
  lists as closed instead of vanishing from both lists.
- Edit check `validateCreditAmountNotBelowUsed` (`EditCreditNote.service.ts:138`, `EditVendorCredit.service.ts:142`)
  compares the new **total**, not `creditNoteModel.amount`.
- `validateCreditRemainingAmount` (apply, refund) and `validateVendorCreditRemainingCredit` already read
  `creditsRemaining`, so they follow the getter.

Knock-on readers to check and test in P4a: `ob/Statements` (`Statements.service.ts:143` uses `creditsRemaining`, and
`:151` shows `n.amount` as the original; both move to the total); the credit-note and vendor-credit transformers
(`credits_remaining`, `formatted_credits_remaining`); the "credits to apply" lists, which filter with the `open`
modifier (credit memos in Receive payment, vendor credits in Pay bills and `bills-to-apply`); A/R and A/P aging and
customer/vendor balances (they read the ledger, so they were right; the invariant proves list and ledger now agree).

_Why:_ remaining credit must equal what the credit actually took off A/R or A/P; anything else lets money be applied
or paid out that was never credited. Written test-first: the failing spec is committed before the fix.

**Existing data impact.** Yes, live data can already be over-applied: header discount and adjustment exist on
credit notes and vendor credits since upstream's 2024-11-28 migrations, and nothing stopped applying or refunding up
to the subtotal. An over-applied credit memo leaves invoices showing less due than A/R holds; an over-refunded one
leaves the customer with an A/R debit that no invoice explains (A/P mirror for vendor credits). The fix changes no
stored data and does not try to repair it. Instead:

- The invariant `p4_credit_never_over_used` (below) runs a **read-only** check across **all** credit notes and vendor
  credits (not only those it creates): `refunded + applied > total + 0.005` is flagged with document number, total,
  used and excess. It fails the run when any row is flagged, so an operator sees it on the first run after upgrade.
- The P4a PR text and `UPGRADE.md` tell the operator what to do with each flagged row: remove the excess application
  (unapply on the credit memo or vendor credit, then re-apply no more than the remaining credit), or void the excess
  refund (A1) and record the correct one; closed periods need the A1 closing-date override; the customer's or
  vendor's balance is then re-checked against the statement. The engine refuses any further use of such a credit
  (remaining is 0), so the problem cannot grow after upgrade.

### D2. Refund receipt = an Evenbooks document that owns one credit note and one full refund of it [P4b]

`POST /api/ob/refund-receipts` creates, in **one** `uow.withTransaction`: an open credit note (lines, tax, Class/
Location, inventory return as usual) via `CreateCreditNoteService.createCreditNote(dto, trx)`, then a refund of its
whole **total** (D9) from the **Refund from** account via `CreateRefundCreditNoteService.createCreditNoteRefund(...,
trx)`, then the `ob_refund_receipts` row linking both. Any failure rolls everything back.

Net GL (accrual), customer bought 100 of taxable goods at 8% and gets 108 back from the bank:

| Rows                    | Account           | Debit  | Credit |
| ----------------------- | ----------------- | ------ | ------ |
| `CreditNote`            | Sales (income)    | 100.00 |        |
| `CreditNote`            | Sales Tax Payable | 8.00   |        |
| `CreditNote`            | A/R (customer)    |        | 108.00 |
| `RefundCreditNote`      | A/R (customer)    | 108.00 |        |
| `RefundCreditNote`      | Checking          |        | 108.00 |
| **Totals / net effect** |                   | 216.00 | 216.00 |

A/R nets to zero on the same date. _Why:_ reusing the credit note gets inventory returns, tax, dimensions, A1 void,
reports and B4 for free; a new posting type would duplicate all of them. The cost is the A/R pass-through pair (Q1).

- Number: the credit note's number (credit-memo sequence); the refund's `reference_no` is the check no. if given.
- **Refund from** must be a bank, cash or credit-card account (D6). Error `REFUND_ACCOUNT_INVALID`.
- Statements (`ob/Statements`, Evenbooks-owned) and the All sales list show the pair as **one** "Refund receipt" line;
  the credit-memo list and the "credits to apply" lists exclude credit notes owned by a live refund receipt. _Moved to
  P4c:_ P4b ships the engine only; the one-line rows in statements and All sales land with the P4c list work.

### D3. A refund receipt's halves cannot be changed on their own [P4b]

An Evenbooks subscriber (`RefundReceiptGuard`) on the engine's credit-note events `onCreditNoteEditing`,
`onCreditNoteDeleting`, `onCreditNoteRefundCreating` and `onCreditNoteRefundDeleting` refuses any write to a credit
note or refund that a **live** `ob_refund_receipts` row owns: `REFUND_RECEIPT_MANAGED` "This is part of a refund
receipt. Open the refund receipt instead." Applying to invoices has no pre-write event (only
`onApplyToInvoicesCreate`, which is declared but never emitted, and `onApplyToInvoicesCreated`, emitted inside the
transaction after the insert); the guard listens on `onCreditNoteApplyToInvoiceCreated` with `suppressErrors: false`
so a throw rolls the apply back. (A refund receipt's credit is fully refunded, so `creditsRemaining` is 0 and the
apply is already refused; the guard is defence in depth.)

The A1 registry (Evenbooks-owned) gets `dependantRows` on `CreditNote` and `RefundCreditNote` pointing at
`ob_refund_receipts` with `where: { voided_at: null }`, beside `CreditNote`'s existing `dependants` callback, so
`POST /credit-notes/:id/void` and `POST /credit-notes/refunds/:id/void` are refused.

**PATCH bypass (chosen: direct column update).** `PATCH /api/ob/refund-receipts/:id` changes only text: the credit
note's `note` (message) and `terms_conditions` (memo), the refund's `reference_no`, and the payment-details row. It
writes those columns directly with `trx(table).where('id', ...).update({...})` inside one transaction, after locking
the `ob_refund_receipts` row, and does **not** go through `EditCreditNoteService`, so no `onCreditNoteEditing` fires
and the guard needs no exception. Any money, date, line or account field in the body is refused (400). Not chosen: a
CLS context flag that the guard honours, because a flag that turns a guard off is easy to leak into other writes.

### D4. Voiding: A1 everywhere; the refund receipt voids both halves in one transaction [P4b]

- Sales receipt, credit memo, vendor credit and the two engine refunds void through the existing A1 routes
  (`POST /api/<route>/:id/void { reason }`). Reversal rows use the original date, so the closing date (with A1's
  `x-closing-date-acknowledge` / `x-closing-date-password` override) and bank reconciliation guards apply unchanged.
  Hard delete of posted documents stays refused by `PostedDocumentGuardInterceptor`.
- Existing blockers stay: a receipt in a live bank deposit; a credit memo or vendor credit that is applied or refunded
  ("remove those first"). The web offers the unapply action right next to the message (P4d).
- `POST /api/ob/refund-receipts/:id/void { reason }`: in one transaction, lock the `ob_refund_receipts` row, set
  `voided_at` (this releases the D3 `dependantRows` filter inside the same transaction), then
  `VoidDocumentService.voidDocument(registry.RefundCreditNote, refundId, reason, trx)` then
  `voidDocument(registry.CreditNote, creditNoteId, reason, trx)` (the first argument is the registry descriptor, as
  `ob/Payments/RefundSettlement.service.ts` does). If the refund's bank row is reconciled or the date is closed
  without override, the whole void rolls back.
- Registry `zeroColumns` for `SaleReceipt` and `CreditNote` gain `taxAmountWithheld` (new column, D1) [P4a].
- Applying and unapplying credits are non-posting links, not documents: unapply stays a `DELETE` of the link row.

### D5. Credits are applied together with the payment, atomically (new `ob/CreditApplications`) [P4b]

- `POST /api/ob/receive-payment` body `{ customer_id, payment: CreatePaymentReceivedDto | null, credit_memos:
[{ credit_note_id, entries: [{ invoice_id, amount }] }], unapplied_payments: [{ payment_received_id, entries }] }`.
  `payment` may be null when credits alone settle the invoices. Returns the ids.
- `POST /api/ob/pay-bills` body `{ payments: [CreateBillPaymentDto], vendor_credits: [{ vendor_credit_id, entries:
[{ bill_id, amount }] }] }`. Same shape for A/P: credits first, then one bill payment per vendor. This also makes
  today's per-vendor loop in Pay bills atomic.
- Both endpoints, in **one** transaction:
  1. **Validate the body before any lock**: duplicate `credit_note_id` / `vendor_credit_id` / `payment_received_id`
     entries are refused (`CREDIT_APPLICATION_INVALID`, the client must merge them); amounts > 0.
  2. **Lock in a fixed order** to avoid deadlocks between two concurrent requests: all invoices (or bills) by
     ascending id `FOR UPDATE`, then all credit notes / unapplied payments (or vendor credits) by ascending id. The
     upstream apply services then re-lock the same rows, which is a no-op inside the transaction.
  3. **Sum per document before checking**: entries are summed per invoice (or bill) across every credit, unapplied
     payment and the payment itself, and the sum must not exceed the locked due amount (upstream
     `validateInvoicesRemainingAmount` checks each entry on its own, so two credits of 60 on an invoice due 100 would
     each pass). Per credit, the sum of its entries must not exceed its locked `creditsRemaining` (D9). Every
     invoice, bill and credit must belong to `customer_id` / the payment's vendor.
  4. Apply credit memos (`CreditNoteApplyToInvoices`, trx), apply unapplied payments (A5
     `CustomerCreditsService.applyCredit`, which gains an optional `trx`; Evenbooks-owned), or apply vendor credits
     (`ApplyVendorCreditToBills`, trx), then create the payment(s) with trx.
- **Credit-sync subscribers run inside the transaction and must throw.** The upstream subscribers that bump
  `invoices_amount` / `invoiced_amount` and the invoices' / bills' `credited_amount` (`CreditNoteApplySync*`,
  `ApplyVendorCreditSync*`) use `@OnEvent` with the default `suppressErrors: true`, so a failure there is swallowed
  and leaves the link row without its balance update. P4b sets `suppressErrors: false` on them (one-word upstream
  edit each, noted in the commit message) and the spec proves a thrown sync rolls everything back.
- **Idempotency**: both routes use the engine's `Idempotency` module (`@Idempotent()` + `@IdempotencyTransaction()`,
  `Idempotency-Key` header, as `ob/SalesTax` payments do). The web sends one key per Save click, so a double click or
  a network retry returns the first result instead of applying credits twice.
- Neither endpoint posts GL of its own: credit applications move no money; the payments post as before.
- Errors: `CREDIT_APPLICATION_INVALID` (400, with the offending entry), `CREDIT_EXCEEDS_REMAINING`,
  `INVOICE_EXCEEDS_DUE` / `BILL_EXCEEDS_DUE` (409), plus the engine's own payment errors unchanged.
- Permissions: the payment's (`PaymentReceive` Create / `PaymentMade` Create) **and** `CreditNote` Edit /
  `VendorCredit` Edit when credits are applied.

_Why:_ two browser calls (apply credit, then pay) can half-succeed and a retry then double-applies.

### D6. Refunds come out of, or go into, a bank, cash or credit-card account only [P4b]

The upstream account-type check on credit-note refunds is commented out (`CreateRefundCreditNote.service.ts:103-106`),
so any account, even A/R or UF, is accepted today. Vendor-credit refunds check upstream for `bank`, `cash` and
`fixed-asset` (`CreateRefundVendorCredit.service.ts:163-169`). An Evenbooks subscriber (`RefundAccountGuard`) on
`onCreditNoteRefundCreating` and `onVendorCreditRefundCreating` (both emitted inside the transaction before the
insert) allows only account types `bank`, `cash` and `credit-card`, and never UF's slug, for **all** refunds (engine
credit-note refunds, refund receipts, vendor-credit refunds): `REFUND_ACCOUNT_INVALID` "Choose a bank, cash or credit
card account." For vendor-credit refunds the upstream check runs first and still refuses `credit-card`, so the
effective set there is bank and cash (the guard additionally removes `fixed-asset`); adding credit cards would need
another upstream edit and is not in P4.

_Why:_ A5's invariant is UF balance = sum of undeposited items; a refund in or out of UF breaks it, and a refund
"paid" from A/R or an expense account is not a refund.

### D7. Payment method and check no. live in one Evenbooks side table [P4b]

`ob_document_payment_details (reference_type, reference_id)` unique, `payment_method` (one of `cash`, `check`,
`credit_card`, `debit_card`, `bank_transfer`, `other`), `check_number`. The refund receipt writes its row in the D2
transaction. The sales receipt form writes it with `PUT /api/ob/payment-details/sale_receipt/:id` after the receipt
saves; the field is informational (no GL), so a failure shows "Saved, but the payment method wasn't stored" and keeps
the receipt. `GET` returns it with the receipt in the web data layer.

### D8. Web forms save posted, never draft [P4c, P4d]

The web sends `closed: true` (receipt) and `open: true` (credit note, vendor credit). Drafts made elsewhere open and
save as posted. _Why:_ QuickBooks Online has no draft sales forms; drafts post nothing and would confuse balances.

## GL entries per document (all balance)

Amounts in the base currency; foreign currency multiplies by `exchange_rate` as the engine already does. Every set
below is pinned by a Jest test and an invariant.

| Document (reference type)                      | Debit                                                              | Credit                                     |
| ---------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------ |
| Sales receipt 100 + 8 tax, deposit to UF       | UF 108.00                                                          | Sales 100.00; Sales Tax Payable 8.00       |
| Same, inventory item cost 40 (cost GL)         | Cost of goods sold 40.00                                           | Inventory 40.00                            |
| Sales receipt with discount 10 / adjustment +2 | Discount 10.00 (and deposit reduced)                               | Other charges 2.00 (deposit raised)        |
| Credit memo 50 + 4 tax                         | Sales 50.00; Sales Tax Payable 4.00                                | A/R (customer) 54.00                       |
| Credit memo 100, discount 10                   | Sales 100.00                                                       | Discount 10.00; A/R 90.00 (remaining 90)   |
| Credit memo, inventory return cost 20          | Inventory 20.00                                                    | Cost of goods sold 20.00                   |
| Apply credit memo 30 to an invoice             | none (invoice `credited_amount` +30, credit `invoices_amount` +30) | none                                       |
| Refund of a credit memo 24 from Checking       | A/R (customer) 24.00                                               | Checking 24.00                             |
| Refund receipt 108 (D2)                        | Sales 100; Sales Tax Payable 8; A/R 108                            | A/R 108; Checking 108                      |
| Vendor credit 50 (category line, Supplies)     | A/P (vendor) 50.00                                                 | Supplies 50.00 (inventory item: Inventory) |
| Apply vendor credit 50 to a bill               | none (bill `credited_amount` +50, credit `invoiced_amount` +50)    | none                                       |
| Vendor credit refund 20 into Checking          | Checking 20.00                                                     | A/P (vendor) 20.00                         |
| Receive payment 78 with a 30 credit memo (D5)  | UF 78.00 (the payment only)                                        | A/R 78.00                                  |
| Any A1 void                                    | the mirror of the original rows, same date, note `Voided`          |                                            |

## API summary

New (Evenbooks, `packages/server/src/modules/ob/`, all P4b):

- `ob/RefundReceipts/`: `POST /api/ob/refund-receipts`, `GET /api/ob/refund-receipts` (`customer_id`, date range,
  `include_voided`), `GET /api/ob/refund-receipts/:id` (credit-note lines, refund account, payment details, `voided`),
  `PATCH /api/ob/refund-receipts/:id` (text fields only, D3), `POST /api/ob/refund-receipts/:id/void`. Body for
  create: the credit-note DTO fields (`customer_id`, `date`, `entries[]` with `tax_rate_id` and tracking categories,
  `discount`, `adjustment`, `note`, `terms_conditions`, `branch_id`) plus `refund_account_id`, `payment_method`,
  `check_number`. Create is `@Idempotent()`. Permission `CreditNote` Create/Delete (void), View (reads). Errors as
  D2/D3 plus the engine's credit-note and refund errors unchanged.
- `ob/CreditApplications/`: `POST /api/ob/receive-payment`, `POST /api/ob/pay-bills` (D5).
- `ob/PaymentDetails/` (or inside `RefundReceipts`): `GET`/`PUT /api/ob/payment-details/:type/:id` (D7).
- Subscribers: `RefundReceiptGuard` (D3), `RefundAccountGuard` (D6).

In P4a: `SalesTaxPeriodLock.subscriber` extension (D1), `ob/Search` totals, `ob/Statements` totals (D9).

Existing engine routes used by the web as is: `/sale-receipts`, `/credit-notes` (+ `apply-invoices`, `applied-
invoices`, `refunds`), `/vendor-credits` (+ `bills-to-apply`, `apply-to-bills`, `applied-bills`, `refund`), A1
`/:route/:id/void`, A5 `GET /ob/customers/:id/credits`. Wire format is snake_case (`http.ts` camelises responses).

## Migrations

- **P4a** (tax columns): `20261227120000_ob_sales_tax_receipts_credit_notes.ts`. `sales_receipts`, `credit_notes`:
  `is_inclusive_tax BOOLEAN DEFAULT false`, `tax_amount_withheld DECIMAL(13,2) DEFAULT 0` (same precision as the
  2024 invoice/bill change, `20240801130829_...`). Existing rows: 0, so existing GL is unchanged. `down` drops them.
- **P4b**: `20261228130000_ob_credits_paid_at_sale.ts`:
  - `ob_refund_receipts`: `id`, `credit_note_id` UNIQUE, `refund_credit_note_id` UNIQUE, `customer_id` (idx),
    `refund_account_id`, `amount DECIMAL(13,3)`, `date`, `created_by`, `voided_at`, `voided_by`, `void_reason`,
    timestamps. Never deleted.
  - `ob_document_payment_details`: `id`, `reference_type VARCHAR(30)`, `reference_id`, unique (`reference_type`,
    `reference_id`), `payment_method VARCHAR(20)`, `check_number VARCHAR(20)`, timestamps.
  - `down` drops the two `ob_` tables.
- Both in `packages/server/src/database/tenant/migrations/`, after the newest existing
  `20261225120000_ob_report_schedules.ts`; if another branch lands a later migration first, rename to the next free
  timestamp at rebase (the C2 rename note explains why a dev DB then needs a reset). Migration specs as in
  `Payments.migrations.spec.ts`.

## Upstream files that must change (each gets a note in the commit message, one row per module)

| File(s)                                                                                                                                     | Change                                                                                     | PR  |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | --- |
| `SaleReceipts/commands/SaleReceiptDTOTransformer.service.ts`, `SaleReceipts/SaleReceipts.module.ts`, `SaleReceipts/dtos/SaleReceipt.dto.ts` | attach tax rates and `taxAmountWithheld`; accept `isInclusiveTax`; provide the tax service | P4a |
| `SaleReceipts/models/SaleReceipt.ts`, `SaleReceipts/queries/SaleReceiptTransformer.ts`                                                      | tax fields; `total` includes exclusive tax; expose `tax_amount_withheld`, tax lines        | P4a |
| `SaleReceipts/ledger/SaleReceiptGL.ts`, `SaleReceipts/ledger/SaleReceiptGLEntries.ts`                                                       | Cr Sales Tax Payable per taxed line                                                        | P4a |
| `CreditNotes/commands/CommandCreditNoteDTOTransform.service.ts`, `CreditNotes/CreditNotes.module.ts`, `CreditNotes/dtos/CreditNote.dto.ts`  | same as receipts                                                                           | P4a |
| `CreditNotes/models/CreditNote.ts`, `CreditNotes/queries/CreditNoteTransformer.ts`                                                          | tax fields; `creditsRemaining`, `open`/`closed`/status sort on the total (D9)              | P4a |
| `CreditNotes/commands/EditCreditNote.service.ts`                                                                                            | edit check compares the new total (D9)                                                     | P4a |
| `CreditNotes/commands/CreditNoteAccrualGL.ts`, `CreditNotes/commands/CreditNoteGLEntries.ts`                                                | Dr Sales Tax Payable per taxed line                                                        | P4a |
| `CreditNoteRefunds/commands/RefundCreditNoteCashGL.ts`                                                                                      | tax share by `refundRatio` on cash basis                                                   | P4a |
| `VendorCredit/models/VendorCredit.ts`, `VendorCredit/commands/EditVendorCredit.service.ts`                                                  | `creditsRemaining`, `open`/`closed`/status sort and the edit check on the total (D9)       | P4a |
| `CreditNotesApplyInvoice/subscribers/CreditNoteApplySync*.ts`, `VendorCreditsApplyBills/subscribers/ApplyVendorCreditSync*.ts`              | `suppressErrors: false` (D5)                                                               | P4b |
| `packages/server/test/` e2e specs for sale receipts / credit notes / vendor credits, only if an assertion relied on the old behaviour       | adjust expectation                                                                         | P4a |

Everything else (registry, subscribers, statements, search, CustomerCredits `trx`) is in `ob/`. No `packages/webapp`
change.

## Web (`packages/web`, P4c and P4d)

Routes replace the four placeholders: `/sales-receipts/new|$id`, `/refund-receipts/new|$id` (P4c),
`/credit-memos/new|$id`, `/vendor-credits/new|$id` (P4d). `new-menu.ts` points the entries there; `use-open-txn.ts`
gets the cases; the customer row menu gains "Create sales receipt" (P4c); the vendor row menu "Create vendor credit"
(P4d).

**Shared pieces (P4c):**

- `features/sales-forms/SalesFormPage.tsx`: one full-screen form driven by a `SalesFormKind` config
  (`sales-receipt | credit-memo | refund-receipt`), built from what `InvoiceFormPage` already exports (`LineGrid`,
  `TotalsBlock`, `DateField`) plus `CustomFieldsBlock` and `MakeRecurringButton` (receipt, credit memo). No refactor
  of `InvoiceFormPage` beyond exports. Pure logic in `sales-form-logic.ts` (zod schema, totals with tax, wire mapping
  per kind).
- `components/VoidTxnDialog.tsx` + `ds().voidDocument(route, id, reason)`: the "More" menu's Void, reason optional,
  maps `DOCUMENT_HAS_DEPENDANTS`, `DOCUMENT_VOIDED`, closing-date and reconciliation errors to readable text. A voided
  document opens read-only with a "Voided" badge.
- Data: `data/engine/sales-forms.ts` (receipts, credit notes, refund receipts, payment details), `ObPath` entries,
  `mockSource` versions (sample data supports create and list; no void), wire tests with stubbed `fetch`. Every
  posting call sends an `Idempotency-Key` generated once per Save click.
- Lists: All sales gets types "Sales receipt", "Credit memo", "Refund receipt" in the Type filter and rows (open
  balance: receipt 0; credit memo = remaining credit shown negative; refund receipt 0); the customer's transaction list
  the same. Credit notes owned by a live refund receipt are dropped from credit-memo rows (D2).

**Field order and wording** (layout from `UX_PARITY_SPEC.md` 3.3, 3.5, 3.6, 3.13; text in our own words):

- **Sales receipt** (P4c): Customer · Email · Billing address · Sales receipt date · Payment method · Reference no. ·
  **Deposit to** (default Undeposited Funds; bank, cash, other current asset) · Location / Class / No. Grid as the
  invoice (product, description, qty, rate, amount, tax, Class per line). Bottom-left: "Message on receipt", "Note
  for statements". Totals: Subtotal, Discount, Sales tax, Total, "Amount paid", "Balance due 0.00". Footer: Cancel,
  Clear/Revert, Make recurring, More (Void), Save, Save and new ▾ (Save and close).

  **Deferred from P4c (follow-ups, still P4):** the P4c screens ship without three items above, each tracked here
  until a later P4 PR lands it:

  1. _Make recurring_ in the sales receipt footer (B4 recurring type `sales_receipt` exists on the engine; the web
     button is not wired yet). **Deferred.**
  2. _Class per line_ in the receipt grids: P4c sends one Class for the whole transaction. **Deferred.**
  3. _Other current asset_ accounts in **Deposit to**: P4c offers Undeposited Funds, bank and cash only. **Deferred.**

- **Refund receipt** (P4c): Customer · Email · Billing address · Refund receipt date · Payment method · **Refund
  from** (bank, cash, credit card; shows the balance) · Check no. (when the account is a bank) · Location / Class /
  No. Grid and totals as the receipt ending in "Total refunded". Editing an existing one: lines, amounts, date and
  account are read-only with the hint "To change amounts, void this refund receipt and enter a new one." (Q2).
- **Credit memo** (P4d): Customer · Email · Billing address · Credit memo date · Location / Class / No. Grid as the
  invoice. "Message on credit memo", "Note for statements". Totals end in "Total credit". After save, **More**:
  "Apply to invoices" (dialog: open invoices, amount per invoice, defaults oldest first), "Give a refund" (dialog:
  account, date, amount up to the remaining credit, reference), "Applied to" history with Remove, Void.
- **Vendor credit** (P4d): Vendor · Mailing address · Date · Ref no. · Location; "Credit amount" top-right. Grids:
  Category details and Item details (reuse `features/expenses/PurchaseGrids.tsx` and `purchase-form.tsx`). Memo.
  More: "Apply to bills", "Record a refund" (bank or cash; D6), Void.
- **Receive payment** (P4d): a second grid "Credits" under the open invoices when the customer has credit memos or
  unapplied payments (A5): checkbox · Description ("Credit memo #1007 (2026-12-01)") · Original amount (the total)
  · Open balance · Amount used. Ticking uses the open balance, applied to ticked invoices oldest first by a pure
  `allocateCredits` in `payment-allocation.ts`. Amount received may be 0 when credits cover the invoices. Totals:
  "Amount to apply" = payment + credits; "Amount to credit" unchanged. Saves through `POST /api/ob/receive-payment`.
- **Pay bills** (P4d): column "Credit applied" per bill, filled from the vendor's open credits (oldest first) when the
  row is ticked, editable down to 0; Payment = open balance − credit applied. Saves through `POST /api/ob/pay-bills`.
- Permissions via `useCan()`: `SaleReceipt`, `CreditNote`, `VendorCredit` (Create/Edit/Delete for void), plus
  `PaymentReceive` / `PaymentMade` on the payment screens.
- Auto-apply of credits is off (Q3); there is no setting for it yet.

## Invariants (`scripts/evenbooks/accounting_invariants.py`, block `--- P4 ---`)

Listed per PR below. Every run also keeps the earlier blocks green; P4c and P4d add no engine rule and rerun the whole
script.

## PR split (four sequential PRs)

Each PR moves the ROADMAP P4 row to ◐ and adds a "Merged: P4x ..." note; the last one (P4d, or P4c+P4d if merged)
sets it to ☑ and marks the parity note's G7, G8, G10, G13 rows done.

### PR1 = P4a: engine correctness (upstream edits, tax, remaining credit, lock, invariants)

Scope: D1 (sales tax on receipts and credit memos, the upstream edits, tax migration), D9 (remaining credit on the
total, both models, getter + SQL filters + status sort + edit check, `ob/Statements` original/remaining), the C2 tax
period lock for receipts and credit notes, `ob/Search` totals, `zeroColumns` += `taxAmountWithheld`, invariants,
`UPGRADE.md` note on over-applied credits. No new `ob/` module, no web.

Tests (written first; the D9 spec is committed failing before the fix):

- `CreditNotes/models/CreditNote.remaining.spec.ts`, `VendorCredit/models/VendorCredit.remaining.spec.ts`: amount
  discount, percentage discount, negative and positive adjustment, (credit note) exclusive tax; `creditsRemaining`
  equals the A/R or A/P row the GL builder produces; apply/refund of total + 0.01 refused, of exactly total allowed;
  edit below used refused against the total; `open`/`closed` modifiers against a real knex query (an over-used row
  is `closed`).
- `SaleReceipts/ledger/SaleReceiptGL.tax.spec.ts`, `CreditNotes/commands/CreditNoteAccrualGL.tax.spec.ts`: exclusive,
  inclusive, no tax (identical to today's rows), discount + adjustment, exchange rate, line tags on tax rows; **an
  odd-cent, multi-line, inclusive-tax case** (e.g. three lines of 3.33 at 8.875% inclusive) proving rows balance with
  line tax stored at 2 decimals; every ledger balances (`sum(debit) === sum(credit)` to 3 decimals).
- `RefundCreditNoteCashGL.spec.ts` (extend): tax share by ratio, balanced.
- `SalesTaxPeriodLock.spec.ts`: receipt / credit note dated in a filed period refused on create, edit, delete, void,
  credit-note refund.
- `ob/Statements` spec: taxed and discounted credit memo shows total as original and the right remaining.
- `ob/Search` spec: receipt and credit memo show the total.
- Migration spec; server e2e `test/sale-receipts-tax.e2e-spec.ts`, `test/credit-remaining.e2e-spec.ts`.

Invariants:

- `p4_sales_receipt_tax`: receipt 100 + 8% to UF → UF +108, Sales +100, Sales Tax Payable +8, rows balanced; C2
  liability report +8 for the agency; UF = sum of undeposited items; void → all three back, item gone from UF.
- `p4_credit_memo_tax`: credit memo 50 + 8% → A/R −54, liability −4; balanced; `credits_remaining` = 54.
- `p4_credit_remaining_discounted`: a credit memo 100 with discount 10 and a vendor credit 100 with discount 10:
  `credits_remaining` equals the A/R (A/P) row actually posted (90); applying or refunding 90.01 is refused and
  changes nothing; applying 90 works and remaining is 0.
- `p4_credit_never_over_used` (read-only, all data, run first and last in the block): for **every** credit note and
  vendor credit in the tenant, `refunded + applied <= total + 0.005`. Prints each violating document (number, total, used, excess); see D9
  "Existing data impact".
- `p4_statement_aging_taxed_credit`: with a taxed credit memo partly applied, the customer statement's balance, the
  A/R aging total for the customer and the ledger A/R balance all agree.
- `p4_tax_period_lock`: after filing a period, a credit memo and a sales receipt dated in it are refused (no override
  path, as C2). Voiding a taxed credit-memo refund is refused when a **cash-basis** agency filed the period; a refund
  moves tax only in the cash basis, so an accrual agency's filed liability does not change and the void is allowed.
- `p4_all_balanced`: for `SaleReceipt`, `CreditNote`, `RefundCreditNote`, `VendorCredit`, `RefundVendorCredit`,
  debits = credits per reference, including voided ones.

Acceptance: taxed receipts and credit memos post tax and show it in the C2 liability report; no credit can be used
beyond its posted total; the read-only check reports existing over-used credits; all P4a tests and invariants green
against a live stack; full e2e suite with only known failures.

### PR2 = P4b: `ob/` engine for refund receipts and credit applications

Scope: `ob/RefundReceipts` (D2-D4), `ob/CreditApplications` (D5, both sides), `RefundAccountGuard` (D6) for all
refunds, payment details (D7), sync subscribers `suppressErrors: false`, migration
`20261228130000_ob_credits_paid_at_sale.ts`. No web.

Tests:

- `ob/RefundReceipts/RefundReceipts.service.spec.ts`: one transaction; failure in the refund step leaves no credit
  note; full refund of a taxed, discounted credit (D9); refund-from UF / A/R / expense refused; void order and
  rollback when the second void fails; PATCH writes only text columns and refuses money fields; PATCH does not fire
  `onCreditNoteEditing`.
- `ob/RefundReceipts/RefundReceiptGuard.subscriber.spec.ts` (edit, delete, refund create/delete, apply refused on
  owned halves; allowed after void); `VoidDocuments.registry.spec.ts` (new `dependantRows`).
- `ob/CreditApplications/CreditApplications.service.spec.ts`: customer/vendor mismatch; duplicate credit ids
  refused; two entries on one invoice summing above due refused (each alone fits); over-apply of a credit across
  several invoices refused; credits only (`payment: null`); rollback when the payment create throws; rollback when a
  sync subscriber throws; lock order is ascending ids; `CustomerCredits` with outer `trx`.
- **Parallel double-submit** e2e: two concurrent `POST /ob/receive-payment` (and `pay-bills`) with the same credit,
  different keys: exactly one succeeds, the other gets `CREDIT_EXCEEDS_REMAINING`, no deadlock error; same key twice:
  one apply, identical responses.
- `ob/Refunds/RefundAccountGuard.subscriber.spec.ts`: credit-note refund and vendor-credit refund from/to UF, A/R,
  expense and fixed-asset refused; bank, cash (and credit card on credit-note refunds) allowed.
- Migration spec; server e2e `test/ob-refund-receipts.e2e-spec.ts`, `test/ob-credit-applications.e2e-spec.ts`.

Invariants:

- `p4_refund_receipt_atomic`: refund receipt 108 from Checking → customer A/R unchanged, Checking −108, Sales −100,
  tax −8; a create with Refund from = UF fails and leaves the credit-note count unchanged; `POST /credit-notes/:id/void`
  and `POST /credit-notes/refunds/:id/void` on its halves refused; ob void → every balance back to before.
- `p4_refund_account_types`: credit-note refund and vendor-credit refund into UF or A/R refused; A5 UF check holds.
- `p4_receive_payment_with_credits`: invoice 108, credit memo 30, `POST /ob/receive-payment` with payment 78 →
  invoice due 0, credit remaining 0, customer A/R 0, UF +78; an over-apply body, a duplicate-credit body and a
  split-entries-above-due body each change nothing (payment count, credit remaining and invoice due unchanged).
- `p4_pay_bills_with_credits`: bill 200, vendor credit 50 + payment 150 in one call → bill due 0, vendor A/P 0;
  vendor credit refund 20 into Checking → Dr Checking / Cr A/P, balanced.
- `p4_credit_apply_double_submit`: the same receive-payment body sent twice in parallel with one idempotency key →
  credit applied once, one payment.
- `p4_credit_never_over_used` and `p4_all_balanced` rerun.

Acceptance: refund receipt is all-or-nothing and its halves cannot be touched alone; credits plus payment apply
atomically, cannot over-apply under concurrency or retry; refunds only touch bank/cash/credit-card accounts.

### PR3 = P4c: web, paid-at-sale screens

Scope: shared `SalesFormPage`, sales receipt and refund receipt screens, `VoidTxnDialog` (the More menu's Void), list
rows in All sales and the customer list, the refund receipt as one line in statements and All sales (D2, moved from
P4b), `new-menu.ts` / `use-open-txn.ts` cases, customer row "Create sales
receipt", data layer with idempotency keys.

Tests: vitest `sales-form-logic.test.ts` (totals, tax, wire mapping per kind), `VoidTxnDialog.test.tsx`, transaction
row mappers for the new kinds, `engine/sales-forms.test.ts` (wire shape). Playwright: `sales-receipts.spec.ts`
(receipt with a taxed line and a Class to UF → listed in All sales and in the bank deposit's payments to deposit →
void → gone from both; a receipt in a deposit refuses void with the message); `refund-receipts.spec.ts` (refund
receipt from Checking → one row "Refund receipt" in All sales and the customer list, customer balance unchanged →
void → both halves reversed). Invariants: whole script rerun.

Acceptance: a QBO user can enter, find, open and void sales receipts and refund receipts with tax, Class/Location and
payment method; no placeholder left for those two entries.

### PR4 = P4d: web, credits

Scope: credit memo form (apply / refund dialogs, Applied-to history, Void), vendor credit form (apply / refund, Void),
Credits grid in Receive payment, "Credit applied" in Pay bills, list rows, vendor row "Create vendor credit".

Tests: vitest `allocateCredits`, Pay bills credit allocation in `pay-bills.test.ts`, credit memo apply/refund dialogs,
vendor-credit form mapping, one idempotency key per Save. Playwright: `credit-memos.spec.ts` (credit memo → Receive
payment shows it under Credits → tick invoice and credit, pay the rest → invoice Paid; second credit memo → Give a
refund; void blocked while applied → Remove → void); `vendor-credits.spec.ts` (vendor credit → Pay bills shows Credit
applied → pay → bill Paid; record a refund; void); a double-clicked Save in Receive payment applies once.
Invariants: whole script rerun.

Acceptance: credits are usable from both payment screens and their own forms; all four "+ New" placeholders gone;
ROADMAP P4 ☑.

## Dev ports (Team Sales range 5240-5259)

- Web dev server on **5241**: `pnpm --filter @evenbooks/web dev --port 5241`, Playwright with
  `WEB_BASE_URL=http://localhost:5241`.
- If the slice needs its own engine instead of the shared `:8088` stack proxy (AGENT_WORKFLOW step 5), publish it on
  **5240** and point the web at it with `EVENBOOKS_API_URL=http://localhost:5240`; invariants then run against
  `http://localhost:5240`. 5242-5259 stay free for a second web instance or a debugger.
- Do not recreate the shared `mysql`/`redis` containers; restore `evenbooks/server:dev` when done.

## Docs updates (same PRs)

- P4a: ROADMAP P4 row ◐ "Merged: P4a sales tax on receipts and credit memos; remaining credit on the total"; mark
  the "Engine gap" bullet in `design/c2-sales-tax.md` closed; `UPGRADE.md` over-applied credits note; the git history
  rows.
- P4b: ◐ "Merged: P4b refund receipts and atomic credit applications (engine)"; GAP_ANALYSIS row S9 (refund
  receipts: yes); the git history row for the sync subscribers.
- P4c: ◐ "Merged: P4c sales receipt and refund receipt screens"; `packages/web/README.md` status line.
- P4d: ☑ "Merged: P4 credits (credit memo, vendor credit, credits in Receive payment and Pay bills)"; parity note's
  G7, G8, G10, G13 rows done; README status.

## Out of scope

Email and Print or Preview (P3); check printing and "Print later" (check no. is stored only); the closing-date override
prompt in web forms (no web form has it yet; forms show the engine's message); automatic credit application; credit
card credits (G11, P2); multi-currency forms (P10); sales tax on vendor credits (purchase tax is outside the C2
liability by design); credit-card accounts for vendor-credit refunds (upstream refuses them, D6); attachments (P7);
editing a received payment or bill payment after save (P6); delayed credits (already built in B3); automatic repair of
credits over-used before P4a (operator action, D9). **Follow-up, not P4:** `CreditNoteGLEntriesSubscriber` listens
with the default `suppressErrors: true` (`subscribers/CreditNoteGLEntriesSubscriber.ts:20-68`), so a GL write failure
on create/open/edit/delete is swallowed; this predates P4 and gets its own fix (and a check across other GL
subscribers).

## Open questions (with the recommended answer)

- **Q1. Refund receipt through A/R or straight to income?** Recommend **through A/R via the credit note** (D2). It
  reuses inventory, tax, dimensions, void and reports. Statements and All sales show it as one line; A/R detail
  shows the pair, which nets to zero on the same date. A direct-posting type can come later if a reviewer of real
  books objects.
- **Q2. Can a saved refund receipt's amounts be edited?** Recommend **no in P4**: header text only (D3); amounts mean
  void and re-enter. Editing both halves in place needs a refund-edit path the engine does not have.
- **Q3. Auto-apply credits on save?** Recommend **no**; credits are applied in Receive payment or from the credit
  memo. A company setting can follow if users ask.
- **Q4. Cash-basis tax on credit memos?** Recommend: the credit memo's tax rows count for accrual agencies; for cash
  agencies tax moves only when money moves (credit-note refunds, prorated in `RefundCreditNoteCashGL`). An applied
  credit already lowers the invoice's cash tax because less is paid.
- **Q5. Payment method on the sales receipt: side table plus a second call?** Recommend **yes** (D7). It posts
  nothing, so a failed second call is safe; a wrapper endpoint around the upstream receipt create is not worth it.
- **Q6. Which accounts may a refund use?** Recommend **bank, cash and credit card only, for every refund** (D6):
  credit-note refunds (whose upstream check is commented out today), refund receipts and vendor-credit refunds (where
  upstream also refuses credit cards, so bank and cash). Never UF, A/R or expense accounts.
- **Q7. Split?** Recommend **four PRs** (P4a engine correctness, P4b `ob/` engine, P4c paid-at-sale screens, P4d
  credit screens), each with its own tests, invariants and acceptance; P4c and P4d may merge if together they stay
  small. One PR would carry about 15 upstream files, three new `ob/` modules, four forms and two payment screens.
