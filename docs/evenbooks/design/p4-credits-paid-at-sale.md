# P4: credits and paid-at-sale forms (credit memo, sales receipt, refund receipt, vendor credit)

Status: design, 2026-12-14, against `main` at `ebb7cc057`. Owner: Team Sales (M8 web parity slice P4, after M7e).
Gaps closed: G7 credit memo, G8 sales receipt, G13 refund receipt, G10 vendor credit (`design/m8-web-parity.md`).
Builds on A1 void and closing date, A2 Class/Location, A5 undeposited funds and customer credits, C2 sales tax, B4
recurring. Proposed as **two sequential PRs**, P4a then P4b (see "PR split").

## Purpose

A QuickBooks Online user records a sale paid on the spot, a credit to a customer, money handed back to a customer,
and a credit from a supplier. The engine has most of the documents, but the web app opens a placeholder for all four
"+ New" entries, Receive payment cannot use credits, and Pay bills cannot use vendor credits. Two engine problems
also block parity: sales receipts and credit memos post **no sales tax**, and a refund receipt has no document of its
own (today it would be two browser calls that can half-succeed).

## Starting point: what the engine has and what is missing

| Gap | Engine today (upstream + Evenbooks)                                                                                                                                                                                                                                                                                                                                                                                                                       | Missing                                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G8  | `/sale-receipts` CRUD + `:id/close` (`modules/SaleReceipts/`); GL `SaleReceipt` (`ledger/SaleReceiptGL.ts`: Dr deposit account / Cr income per line, discount, adjustment) + cost GL for inventory; A1 void (registry type `SaleReceipt`, blocked while in a bank deposit); A5 lists closed receipts to Undeposited Funds (UF) as deposit sources; A2 line tags reach the ledger; B4 recurring type `sales_receipt`; custom fields; search                | **Sales tax**: the DTO transformer never attaches tax rates and the GL has no tax line (`c2-sales-tax.md` "Engine gap"); payment method; every web screen                    |
| G7  | `/credit-notes` CRUD + `:id/open`; GL `CreditNote` (Dr income per line / Cr A/R); apply to invoices `POST /credit-notes/:id/apply-invoices` (non-posting, rows locked `FOR UPDATE`), unapply `DELETE /credit-notes/applied-invoices/:id`; refunds `POST /credit-notes/:id/refunds` (GL `RefundCreditNote`: Dr A/R / Cr from-account); A1 void of both (credit note blocked while applied or refunded); A2; B4 `credit_memo`; statements list credit notes | **Sales tax** (same gap as receipts); applying credits **together with** a payment in one transaction; a guard that refunds never come out of UF; every web screen           |
| G13 | Only the credit note + refund pair above. No refund-receipt document type                                                                                                                                                                                                                                                                                                                                                                                 | One atomic document (credit and refund, both or neither), its own list identity, guards so its halves cannot be changed separately, payment method and check no.; web screen |
| G10 | `/vendor-credits` CRUD + `:id/open`; GL `VendorCredit` (Dr A/P / Cr item cost, inventory or line `cost_account_id`; description-only "category" lines accepted as on bills); apply `POST /vendor-credits/:id/apply-to-bills` (non-posting, locked), unapply; refund `POST /vendor-credits/:id/refund` (GL `RefundVendorCredit`: Dr deposit account / Cr A/P); A1 void of both; A2; B4 `vendor_credit`                                                     | Applying vendor credits **together with** bill payments in one transaction (Pay bills); UF guard on refund deposits; every web screen                                        |

Web today: "+ New" Credit memo, Sales receipt, Refund receipt and Vendor credit open `PlaceholderPage`
(`app/new-menu.ts`); All sales / All expenses list none of these types; `features/transactions/use-open-txn.ts` has no
case for them; Receive payment and Pay bills have no credits; no web form has a Void action yet.

## Decisions

### D1. Sales tax on sales receipts and credit memos is posted by the engine (upstream edit, unavoidable)

Mirror the invoice exactly, so every rule (rate lookup, inclusive/exclusive, rounding, the discount-order caveat in
`KNOWN_ISSUES.md`) is the same on all sales forms:

- DTO transformers call `ItemEntriesTaxTransactions.assocTaxAmountWithheldFromEntries` (as
  `CommandSaleInvoiceDTOTransformer` does) and accept `isInclusiveTax`.
- Models get `taxAmountWithheld`, `isInclusiveTax`, and `total`/`totalLocal` include exclusive tax the way
  `SaleInvoice.total` does. `amount` (subtotal) keeps its meaning, so existing receipts and credit notes with no tax
  rate keep the same totals and GL.
- GL builders add one tax line per taxed item entry, tagged `taxRateId` and the line's tracking categories:
  **Cr Sales Tax Payable** on a receipt, **Dr Sales Tax Payable** on a credit note. Item lines already post
  `totalExcludingTax`, so the document stays balanced.
- `RefundCreditNoteCashGL` (cash basis) adds the tax share by the same `refundRatio` it uses for income lines.
- C2's liability report already reads every Sales Tax Payable row by `tax_rate_id` except its own payment/adjustment
  types, so receipt tax adds to what is owed and credit-memo tax reduces it with no report change.
- C2's tax return lock (`ob/SalesTax/SalesTaxPeriodLock*`, Evenbooks-owned) is extended to receipts and credit notes:
  create, edit, delete, void, and credit-note refunds.

_Why:_ the parity acceptance says sales tax works on these forms as on invoices, and a refund that never reduces tax
owed is wrong for US sales tax. Tax cannot be added from `ob/` alone: the document total that hits the deposit
account or A/R is computed in the upstream model and transformer.

### D2. Refund receipt = an Evenbooks document that owns one credit note and one full refund of it

`POST /api/ob/refund-receipts` creates, in **one** `uow.withTransaction`: an open credit note (lines, tax, Class/
Location, inventory return as usual) via `CreateCreditNoteService.createCreditNote(dto, trx)`, then a refund of its
whole total from the **Refund from** account via `CreateRefundCreditNoteService.createCreditNoteRefund(..., trx)`,
then the `ob_refund_receipts` row linking both. Any failure rolls everything back.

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
- **Refund from** must be a bank, cash or credit-card account, never UF (D6). Error `REFUND_RECEIPT_ACCOUNT_INVALID`.
- Statements (`ob/Statements`, Evenbooks-owned) and the All sales list show the pair as **one** "Refund receipt" line;
  the credit-memo list and the "credits to apply" lists exclude credit notes owned by a live refund receipt.

### D3. A refund receipt's halves cannot be changed on their own

An Evenbooks subscriber on the engine's credit-note events (`onCreditNoteEditing`, `onCreditNoteDeleting`, apply-to-
invoices creating, `onCreditNoteRefundCreating`, `onCreditNoteRefundDeleting`; confirm the exact keys in
`common/events/events.ts`) refuses any write to a credit note or refund that a **live** `ob_refund_receipts` row owns:
`REFUND_RECEIPT_MANAGED` "This is part of a refund receipt. Open the refund receipt instead." The A1 registry
(Evenbooks-owned) gets `dependantRows` on `CreditNote` and `RefundCreditNote` pointing at `obRefundReceipts` with
`where: { voidedAt: null }`, so `POST /credit-notes/:id/void` and `POST /credit-notes/refunds/:id/void` are refused.

### D4. Voiding: A1 everywhere; the refund receipt voids both halves in one transaction

- Sales receipt, credit memo, vendor credit and the two engine refunds void through the existing A1 routes
  (`POST /api/<route>/:id/void { reason }`). Reversal rows use the original date, so the closing date (with A1's
  `x-closing-date-acknowledge` / `x-closing-date-password` override) and bank reconciliation guards apply unchanged.
  Hard delete of posted documents stays refused by `PostedDocumentGuardInterceptor`.
- Existing blockers stay: a receipt in a live bank deposit; a credit memo or vendor credit that is applied or refunded
  ("remove those first"). The web offers the unapply action right next to the message (P4b).
- `POST /api/ob/refund-receipts/:id/void { reason }`: in one transaction, lock the `ob_refund_receipts` row, set
  `voided_at` (this releases the D3 `dependantRows` filter inside the same transaction), then
  `VoidDocumentService.voidDocument(RefundCreditNote, refundId, reason, trx)` then `voidDocument(CreditNote, ...)`.
  If the refund's bank row is reconciled or the date is closed without override, the whole void rolls back.
- Registry `zeroColumns` for `SaleReceipt` and `CreditNote` gain `taxAmountWithheld` (new column, D1).
- Applying and unapplying credits are non-posting links, not documents: unapply stays a `DELETE` of the link row.

### D5. Credits are applied together with the payment, atomically (new `ob/CreditApplications`)

- `POST /api/ob/receive-payment` body `{ customer_id, payment: CreatePaymentReceivedDto | null, credit_memos:
[{ credit_note_id, entries: [{ invoice_id, amount }] }], unapplied_payments: [{ payment_received_id, entries }] }`.
  One transaction: lock and validate (every invoice and credit belongs to `customer_id`, no amount above a credit's
  remaining or an invoice's due after earlier entries), apply credit memos (`CreditNoteApplyToInvoices`, trx), apply
  unapplied payments (A5 `CustomerCreditsService.applyCredit`, which gains an optional `trx`; Evenbooks-owned), then
  create the payment (`CreatePaymentReceived`, trx) if `payment` is not null. Returns the ids. `payment` may be null
  when credits alone settle the invoices.
- `POST /api/ob/pay-bills` body `{ payments: [CreateBillPaymentDto], vendor_credits: [{ vendor_credit_id, entries:
[{ bill_id, amount }] }] }`. Same shape for A/P: credits first, then one bill payment per vendor, one transaction.
  This also makes today's per-vendor loop in Pay bills atomic.
- Neither endpoint posts GL of its own: credit applications move no money; the payments post as before.
- Errors: `CREDIT_APPLICATION_INVALID` (400, with the offending entry), `CREDIT_EXCEEDS_REMAINING`,
  `INVOICE_EXCEEDS_DUE` / `BILL_EXCEEDS_DUE` (409), plus the engine's own payment errors unchanged.
- Permissions: the payment's (`PaymentReceive` Create / `PaymentMade` Create) **and** `CreditNote` Edit /
  `VendorCredit` Edit when credits are applied.

_Why:_ two browser calls (apply credit, then pay) can half-succeed and a retry then double-applies.

### D6. Refunds never touch Undeposited Funds

An Evenbooks subscriber on `onCreditNoteRefundCreating` and `onVendorCreditRefundCreating` refuses a from/deposit
account with UF's slug: `REFUND_ACCOUNT_UNDEPOSITED` "Choose a bank, cash or credit card account." _Why:_ A5's
invariant is UF balance = sum of undeposited items; a refund in or out of UF would break it.

### D7. Payment method and check no. live in one Evenbooks side table

`ob_document_payment_details (reference_type, reference_id)` unique, `payment_method` (one of `cash`, `check`,
`credit_card`, `debit_card`, `bank_transfer`, `other`), `check_number`. The refund receipt writes its row in the D2
transaction. The sales receipt form writes it with `PUT /api/ob/payment-details/sale_receipt/:id` after the receipt
saves; the field is informational (no GL), so a failure shows "Saved, but the payment method wasn't stored" and keeps
the receipt. `GET` returns it with the receipt in the web data layer.

### D8. Web forms save posted, never draft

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

New (Evenbooks, `packages/server/src/modules/ob/`):

- `ob/RefundReceipts/`: `POST /api/ob/refund-receipts`, `GET /api/ob/refund-receipts` (`customer_id`, date range,
  `include_voided`), `GET /api/ob/refund-receipts/:id` (credit-note lines, refund account, payment details, `voided`),
  `PATCH /api/ob/refund-receipts/:id` (memo, message, payment method, check no., reference only),
  `POST /api/ob/refund-receipts/:id/void`. Body for create: the credit-note DTO fields (`customer_id`, `date`,
  `entries[]` with `tax_rate_id` and tracking categories, `discount`, `adjustment`, `note`, `terms_conditions`,
  `branch_id`) plus `refund_account_id`, `payment_method`, `check_number`. Permission `CreditNote` Create/Delete
  (void), View (reads). Errors as D2/D3 plus the engine's credit-note and refund errors unchanged.
- `ob/CreditApplications/`: `POST /api/ob/receive-payment`, `POST /api/ob/pay-bills` (D5).
- `ob/PaymentDetails/` (or inside `RefundReceipts`): `GET`/`PUT /api/ob/payment-details/:type/:id` (D7).
- Subscribers: `RefundReceiptGuard` (D3), `UndepositedRefundGuard` (D6). `SalesTaxPeriodLock.subscriber` extension (D1).

Existing engine routes used by the web as is: `/sale-receipts`, `/credit-notes` (+ `apply-invoices`, `applied-
invoices`, `refunds`), `/vendor-credits` (+ `bills-to-apply`, `apply-to-bills`, `applied-bills`, `refund`), A1
`/:route/:id/void`, A5 `GET /ob/customers/:id/credits`. Wire format is snake_case (`http.ts` camelises responses).

## Migration

One tenant migration in `packages/server/src/database/tenant/migrations/`, named after the newest existing one
(`20261225120000_ob_report_schedules.ts`): **`20261226120000_ob_credits_paid_at_sale.ts`**. If another branch lands a
`20261226*` migration first, rename to the next free timestamp at rebase (the C2 rename note explains why a dev DB then
needs a reset).

- `sales_receipts`, `credit_notes`: `is_inclusive_tax BOOLEAN DEFAULT false`, `tax_amount_withheld DECIMAL(13,3)
DEFAULT 0` (same precision as the 2024 invoice/bill change). Existing rows: 0, so existing GL is unchanged.
- `ob_refund_receipts`: `id`, `credit_note_id` UNIQUE, `refund_credit_note_id` UNIQUE, `customer_id` (idx),
  `refund_account_id`, `amount DECIMAL(13,3)`, `date`, `created_by`, `voided_at`, `voided_by`, `void_reason`,
  timestamps. Never deleted.
- `ob_document_payment_details`: `id`, `reference_type VARCHAR(30)`, `reference_id`, unique (`reference_type`,
  `reference_id`), `payment_method VARCHAR(20)`, `check_number VARCHAR(20)`, timestamps.
- `down` drops the two `ob_` tables and the two columns. Migration spec as in `Payments.migrations.spec.ts`.

## Upstream files that must change (each gets an `UPSTREAM_DIFF.md` row, one row per module)

| File(s)                                                                                                                                     | Change                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `SaleReceipts/commands/SaleReceiptDTOTransformer.service.ts`, `SaleReceipts/SaleReceipts.module.ts`, `SaleReceipts/dtos/SaleReceipt.dto.ts` | attach tax rates and `taxAmountWithheld`; accept `isInclusiveTax`; provide the tax service |
| `SaleReceipts/models/SaleReceipt.ts`, `SaleReceipts/queries/SaleReceiptTransformer.ts`                                                      | tax fields; `total` includes exclusive tax; expose `tax_amount_withheld`, tax lines        |
| `SaleReceipts/ledger/SaleReceiptGL.ts`, `SaleReceipts/ledger/SaleReceiptGLEntries.ts`                                                       | Cr Sales Tax Payable per taxed line                                                        |
| `CreditNotes/commands/CommandCreditNoteDTOTransform.service.ts`, `CreditNotes/CreditNotes.module.ts`, `CreditNotes/dtos/CreditNote.dto.ts`  | same as receipts                                                                           |
| `CreditNotes/models/CreditNote.ts`, `CreditNotes/queries/CreditNoteTransformer.ts`                                                          | same as receipts                                                                           |
| `CreditNotes/commands/CreditNoteAccrualGL.ts`, `CreditNotes/commands/CreditNoteGLEntries.ts`                                                | Dr Sales Tax Payable per taxed line                                                        |
| `CreditNoteRefunds/commands/RefundCreditNoteCashGL.ts`                                                                                      | tax share by `refundRatio` on cash basis                                                   |
| `packages/server/test/` e2e specs for sale receipts / credit notes, only if an assertion relied on tax being ignored                        | adjust expectation                                                                         |

Everything else (registry, subscribers, statements, search label, CustomerCredits `trx`) is in `ob/` already. No
`packages/webapp` change.

## Web (`packages/web`)

Routes replace the four placeholders: `/sales-receipts/new|$id`, `/credit-memos/new|$id`,
`/refund-receipts/new|$id`, `/vendor-credits/new|$id`. `new-menu.ts` points the entries there; `use-open-txn.ts`
gets the four cases; the customer row menu gains "Create sales receipt"; the vendor row menu "Create vendor credit".

**Shared pieces (P4a):**

- `features/sales-forms/SalesFormPage.tsx`: one full-screen form driven by a `SalesFormKind` config
  (`sales-receipt | credit-memo | refund-receipt`), built from what `InvoiceFormPage` already exports (`LineGrid`,
  `TotalsBlock`, `DateField`) plus `CustomFieldsBlock` and `MakeRecurringButton` (receipt, credit memo). No refactor
  of `InvoiceFormPage` beyond exports. Pure logic in `sales-form-logic.ts` (zod schema, totals with tax, wire mapping
  per kind).
- `components/VoidTxnDialog.tsx` + `ds().voidDocument(route, id, reason)`: the "More" menu's Void, reason optional,
  maps `DOCUMENT_HAS_DEPENDANTS`, `DOCUMENT_VOIDED`, closing-date and reconciliation errors to readable text. A voided
  document opens read-only with a "Voided" badge.
- Data: `data/engine/sales-forms.ts` (receipts, credit notes, refund receipts, payment details), `ObPath` entries,
  `mockSource` versions (sample data supports create and list; no void), wire tests with stubbed `fetch`.
- Lists: All sales gets types "Sales receipt", "Credit memo", "Refund receipt" in the Type filter and rows (open
  balance: receipt 0; credit memo = remaining credit shown negative; refund receipt 0); the customer's transaction list
  the same. Credit notes owned by a live refund receipt are dropped from credit-memo rows (D2).

**Field order and wording** (layout from `UX_PARITY_SPEC.md` 3.3, 3.5, 3.6, 3.13; text in our own words):

- **Sales receipt** (P4a): Customer · Email · Billing address · Sales receipt date · Payment method · Reference no. ·
  **Deposit to** (default Undeposited Funds; bank, cash, other current asset) · Location / Class / No. Grid as the
  invoice (product, description, qty, rate, amount, tax, Class per line). Bottom-left: "Message on receipt", "Note
  for statements". Totals: Subtotal, Discount, Sales tax, Total, "Amount paid", "Balance due 0.00". Footer: Cancel,
  Clear/Revert, Make recurring, More (Void), Save, Save and new ▾ (Save and close).
- **Refund receipt** (P4a): Customer · Email · Billing address · Refund receipt date · Payment method · **Refund
  from** (bank, cash, credit card; shows the balance) · Check no. (when the account is a bank) · Location / Class /
  No. Grid and totals as the receipt ending in "Total refunded". Editing an existing one: lines, amounts, date and
  account are read-only with the hint "To change amounts, void this refund receipt and enter a new one." (Q2).
- **Credit memo** (P4b): Customer · Email · Billing address · Credit memo date · Location / Class / No. Grid as the
  invoice. "Message on credit memo", "Note for statements". Totals end in "Total credit". After save, **More**:
  "Apply to invoices" (dialog: open invoices, amount per invoice, defaults oldest first), "Give a refund" (dialog:
  account, date, amount up to the remaining credit, reference), "Applied to" history with Remove, Void.
- **Vendor credit** (P4b): Vendor · Mailing address · Date · Ref no. · Location; "Credit amount" top-right. Grids:
  Category details and Item details (reuse `features/expenses/PurchaseGrids.tsx` and `purchase-form.tsx`). Memo.
  More: "Apply to bills", "Record a refund" (deposit account; not UF), Void.
- **Receive payment** (P4b): a second grid "Credits" under the open invoices when the customer has credit memos or
  unapplied payments (A5): checkbox · Description ("Credit memo #1007 (2026-12-01)") · Original amount · Open balance
  · Amount used. Ticking uses the open balance, applied to ticked invoices oldest first by a pure
  `allocateCredits` in `payment-allocation.ts`. Amount received may be 0 when credits cover the invoices. Totals:
  "Amount to apply" = payment + credits; "Amount to credit" unchanged. Saves through `POST /api/ob/receive-payment`.
- **Pay bills** (P4b): column "Credit applied" per bill, filled from the vendor's open credits (oldest first) when the
  row is ticked, editable down to 0; Payment = open balance − credit applied. Saves through `POST /api/ob/pay-bills`.
- Permissions via `useCan()`: `SaleReceipt`, `CreditNote`, `VendorCredit` (Create/Edit/Delete for void), plus
  `PaymentReceive` / `PaymentMade` on the payment screens.
- Auto-apply of credits is off (Q3); there is no setting for it yet.

## Tests (written first)

Server Jest (P4a unless marked):

- `SaleReceipts/ledger/SaleReceiptGL.tax.spec.ts`, `CreditNotes/commands/CreditNoteAccrualGL.tax.spec.ts`: exclusive,
  inclusive, no tax (identical to today's rows), discount + adjustment, exchange rate, line tags on tax rows; every
  ledger balances (`sum(debit) === sum(credit)` to 3 decimals).
- `RefundCreditNoteCashGL.spec.ts` (extend): tax share by ratio, balanced.
- `ob/RefundReceipts/RefundReceipts.service.spec.ts`: one transaction; failure in the refund step leaves no credit
  note; UF / expense account refused; void order and rollback when the second void fails; PATCH refuses money fields.
- `ob/RefundReceipts/RefundReceiptGuard.subscriber.spec.ts`; `VoidDocuments.registry.spec.ts` (new dependants).
- `ob/CreditApplications/CreditApplications.service.spec.ts`: customer/vendor mismatch, over-apply, credits only,
  rollback when the payment create throws; `CustomerCredits` with outer `trx`.
- `ob/Refunds/UndepositedRefundGuard.subscriber.spec.ts`; `SalesTaxPeriodLock.spec.ts` (receipt / credit note dated
  in a filed period refused; void too); migration spec.
- Server e2e: `test/ob-refund-receipts.e2e-spec.ts`, `test/ob-credit-applications.e2e-spec.ts` (P4a, both sides),
  `test/sale-receipts-tax.e2e-spec.ts`.

Web vitest: `sales-form-logic.test.ts` (totals, tax, wire mapping per kind), `VoidTxnDialog.test.tsx`, transaction row
mappers for the new kinds, `engine/sales-forms.test.ts` (wire shape); P4b: `allocateCredits`, Pay bills credit
allocation in `pay-bills.test.ts`, credit memo apply/refund dialogs, vendor-credit form mapping.

Playwright (`packages/web/e2e`, live engine):

- P4a `sales-receipts.spec.ts`: receipt with a taxed line and a Class to UF → listed in All sales and in the bank
  deposit's payments to deposit → void → gone from both; a receipt in a deposit refuses void with the message.
- P4a `refund-receipts.spec.ts`: refund receipt from Checking → one row "Refund receipt" in All sales and the customer
  list, customer balance unchanged → void → both halves reversed.
- P4b `credit-memos.spec.ts`: credit memo → Receive payment shows it under Credits → tick invoice and credit, pay the
  rest → invoice Paid; second credit memo → Give a refund; void blocked while applied → Remove → void.
- P4b `vendor-credits.spec.ts`: vendor credit → Pay bills shows Credit applied → pay → bill Paid; record a refund; void.

## Invariants (`scripts/evenbooks/accounting_invariants.py`, block `--- P4 ---`)

P4a:

- `p4_sales_receipt_tax`: receipt 100 + 8% to UF → UF +108, Sales +100, Sales Tax Payable +8, rows balanced; C2
  liability report +8 for the agency; UF = sum of undeposited items; void → all three back, item gone from UF.
- `p4_credit_memo_tax`: credit memo 50 + 8% → A/R −54, liability −4; balanced.
- `p4_refund_receipt_atomic`: refund receipt 108 from Checking → customer A/R unchanged, Checking −108, Sales −100,
  tax −8; a create with Refund from = UF fails and leaves the credit-note count unchanged; `POST /credit-notes/:id/void`
  and `POST /credit-notes/refunds/:id/void` on its halves refused; ob void → every balance back to before.
- `p4_refund_never_uf`: credit-note refund and vendor-credit refund into UF refused; A5 UF check still holds.
- `p4_receive_payment_with_credits`: invoice 108, credit memo 30, `POST /ob/receive-payment` with payment 78 →
  invoice due 0, credit remaining 0, customer A/R 0, UF +78; an over-apply body changes nothing (payment count, credit
  remaining and invoice due all unchanged).
- `p4_pay_bills_with_credits`: bill 200, vendor credit 50 + payment 150 in one call → bill due 0, vendor A/P 0;
  vendor credit refund 20 into Checking → Dr Checking / Cr A/P, balanced.
- `p4_all_balanced`: for every reference type touched (`SaleReceipt`, `CreditNote`, `RefundCreditNote`,
  `VendorCredit`, `RefundVendorCredit`), debits = credits per reference, including voided ones.
- `p4_tax_period_lock`: after filing a period, a credit memo dated in it is refused (no override path, as C2).

P4b adds no engine rule, so no new invariant; it reruns the whole script.

## Dev ports (Team Sales range 5240-5259)

- Web dev server on **5241**: `pnpm --filter @evenbooks/web dev --port 5241`, Playwright with
  `WEB_BASE_URL=http://localhost:5241`.
- If the slice needs its own engine instead of the shared `:8088` stack proxy (AGENT_WORKFLOW step 5), publish it on
  **5240** and point the web at it with `EVENBOOKS_API_URL=http://localhost:5240`; invariants then run against
  `http://localhost:5240`. 5242-5259 stay free for a second web instance or a debugger.
- Do not recreate the shared `mysql`/`redis` containers; restore `evenbooks/server:dev` when done.

## ROADMAP update (same PR)

- P4a: Milestone 8 "Remove `packages/webapp`" bullet: add "Merged: P4a sales receipt and refund receipt (with sales
  tax on receipts and credit memos)". Also add a line to the `packages/web/README.md` status, mark the "Engine gap"
  bullet in `design/c2-sales-tax.md` as closed by P4a, and update GAP_ANALYSIS row S9 (refund receipts: yes).
- P4b: same bullet: "Merged: P4 credits (credit memo, vendor credit, credits in Receive payment and Pay bills)". The
  parity note's G7, G8, G10, G13 rows can then be marked done.

## PR split (two sequential PRs; P4a first)

1. **P4a: engine for all of P4, plus sales receipt and refund receipt screens.** Sales tax on receipts and credit
   memos (D1, the upstream edits), `ob/RefundReceipts` (D2-D4), `ob/CreditApplications` (D5, both sides, so P4b needs
   no engine work), UF guard (D6), payment details (D7), migration, server tests, invariants; web: shared sales form,
   Void dialog, Sales receipt, Refund receipt, list rows. First because every P4b screen depends on its endpoints and
   on credit-memo tax being right before credit memos are entered in the new app.
2. **P4b: credits.** Credit memo form with apply/refund, Credits grid in Receive payment, Vendor credit form with
   apply/refund, Credit applied in Pay bills, list rows, e2e. Web only; reruns the invariants.

If the reviewer wants a smaller P4a, the fallback is to move the two screens into P4b and keep P4a engine-only.

## Out of scope

Email and Print or Preview (P3); check printing and "Print later" (check no. is stored only); the closing-date override
prompt in web forms (no web form has it yet; forms show the engine's message); automatic credit application; credit
card credits (G11, P2); multi-currency forms (P10); sales tax on vendor credits (purchase tax is outside the C2
liability by design); attachments (P7); editing a received payment or bill payment after save (P6); delayed credits
(already built in B3).

## Open questions (with the recommended answer)

- **Q1. Refund receipt through A/R or straight to income?** Recommend **through A/R via the credit note** (D2). It
  reuses inventory, tax, dimensions, void and reports. Statements and All sales show it as one line; A/R detail
  shows the pair, which nets to zero on the same date. A direct-posting type can come later if a reviewer of real
  books objects.
- **Q2. Can a saved refund receipt's amounts be edited?** Recommend **no in P4**: header text only; amounts mean void
  and re-enter. Editing both halves in place needs a refund-edit path the engine does not have.
- **Q3. Auto-apply credits on save?** Recommend **no**; credits are applied in Receive payment or from the credit
  memo. A company setting can follow if users ask.
- **Q4. Cash-basis tax on credit memos?** Recommend: the credit memo's tax rows count for accrual agencies; for cash
  agencies tax moves only when money moves (credit-note refunds, prorated in `RefundCreditNoteCashGL`). An applied
  credit already lowers the invoice's cash tax because less is paid.
- **Q5. Payment method on the sales receipt: side table plus a second call?** Recommend **yes** (D7). It posts
  nothing, so a failed second call is safe; a wrapper endpoint around the upstream receipt create is not worth it.
- **Q6. Refunds into or out of Undeposited Funds?** Recommend **refuse** (D6) to keep A5's UF invariant.
- **Q7. Split vs one PR?** Recommend the two PRs above; one PR would carry about 15 upstream files, three new `ob/`
  modules, four forms and two payment screens, too much to review well.
