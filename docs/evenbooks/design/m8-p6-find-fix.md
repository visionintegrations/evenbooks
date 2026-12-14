# M8 P6: Find and fix transactions (G16, G15, G14)

Status: in progress. Owner: Team Ops. Gaps: `m8-web-parity.md` rows G14, G15, G16 and slice 6.

## Problem

Fixing a mistake starts with finding the transaction and opening it. In the new web app today:

- **G16** The top-bar search filters customers, pages and reports in the browser. It never asks the engine, so it
  cannot find an invoice, bill, payment or amount.
- **G15** Receive payment can only create. A payment row in All sales opens the customer page, and there is no way
  to change the amount or the invoices a payment pays, or to void it.
- **G14** Pay bills creates bill payments, but the nav item "Bill payments" is a placeholder. A wrong bill payment
  can't be opened, edited or voided.

## How QuickBooks Online behaves (UX_PARITY_SPEC.md)

- Top bar (spec 1.1, row "Search"): one search box over contacts and transactions, matching number, name or amount,
  with typed result groups; `Ctrl+Alt+F` focuses it. A transaction result opens its form.
- Receive payment (spec 3.4): the same form opens a saved payment. Grid 1 lists the invoices it pays plus the
  customer's other open invoices; the user changes Amount received or the Payment per invoice and saves. "More"
  offers Void. Overpayment stays as credit (Amount to credit).
- Bill payment (spec 3.12, single-bill variant of Pay bills): payee, payment account, date, ref no., amount, the bills it pays,
  memo. Opened from the Bill payments list and the expense transaction list; More → Void.

## API used (no server change)

Everything exists in the engine:

| Need                              | Endpoint                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Search                            | `GET /api/search?q=&limit=` (`ob/Search/ObSearch.controller.ts`; filtered per type by View ability)         |
| Open a received payment           | `GET /api/payments-received/{id}` (entries with their invoice)                                              |
| Other open invoices               | `GET /api/sale-invoices/receivable?customer_id=` (existing `listOpenInvoices`)                              |
| Save edit                         | `PUT /api/payments-received/{id}` (same body as create)                                                     |
| Void                              | `POST /api/payments-received/{id}/void` (A1, `ob/Void`)                                                     |
| Is it voided?                     | `GET /api/voids?document_type=PaymentReceive&ids=`                                                          |
| Bill payments list                | `GET /api/bill-payments` (existing `listBillPayments`)                                                      |
| Open / edit / void a bill payment | `GET /api/bill-payments/{id}/edit-page`, `PUT /api/bill-payments/{id}`, `POST /api/bill-payments/{id}/void` |

All paths are in the generated OpenAPI schema, so `ObPath` in `http.ts` is unchanged.

### Void vs delete

A1 already made void the only way to remove a posted payment: `PostedDocumentGuard` turns `DELETE` on a posted
payment into `POSTED_DOCUMENT_CANNOT_BE_DELETED`. The web never calls `DELETE`; the form's More menu offers **Void**
only. Void (A1 registry entries `PaymentReceive` and `BillPayment`) keeps the document with zero amounts, zeroes
its entries, takes the applied amount back off each invoice's or bill's `payment_amount`, and posts reversing GL
lines on the payment's date. A voided payment opens read-only with a "Voided" badge; the engine also rejects any
write to it (`DOCUMENT_VOIDED`).

### Accounting entries (existing rules, checked again by the P6 invariants)

Payment of 100.00 from customer C applied 60.00 to INV-1 and 40.00 to INV-2, deposited to Undeposited Funds:

|                             | Debit                                                               | Credit                  |
| --------------------------- | ------------------------------------------------------------------- | ----------------------- |
| Create                      | Undeposited Funds 100.00                                            | A/R (C) 100.00          |
| Edit to 70.00, all on INV-1 | the engine rewrites the payment's GL lines: Undeposited Funds 70.00 | A/R 70.00               |
| Void                        | reversal on the payment date: A/R 70.00                             | Undeposited Funds 70.00 |

Invoice balances: after create INV-1 due falls by 60.00 and INV-2 by 40.00; after the edit INV-1 by 70.00 and INV-2
back to its total; after the void both are back to their totals. A bill payment is the mirror (Dr A/P, Cr bank).

## Web changes

- `data/engine/find-fix.ts` (new): `search`, `payment`, `updatePayment`, `voidPayment`, `billPayment`,
  `updateBillPayment`, `voidBillPayment`. Sample data gets a small matching implementation (`mocks/find-fix.ts`).
- Top bar: transactions, contacts, items and accounts come from the engine (debounced, at most 10), grouped by
  kind; pages and reports stay local. Each result opens its form: invoice, bill, expense, estimate, journal,
  payment and bill payment forms; customer and vendor pages; products and accounts open their edit dialog through
  new `/products/$id` and `/chart-of-accounts/$id` routes. Types with no form yet (sales receipt, credit memo, bank
  deposit) open their list.
- Receive payment: new route `/payments/$id` reuses `ReceivePaymentPage` in edit mode. The outstanding-invoices
  grid and the totals move into their own components (`OutstandingInvoicesGrid`, `PaymentTotalsPanel`), so Sales
  P4d can add a separate Credits grid below without touching them. Customer can't change on an edit (the engine
  refuses it), and the footer gets a More menu with Void.
- All sales and the customer's transaction list open a payment row on `/payments/$id` (`use-open-txn.ts`).
- Bill payments: `/bill-payments` list (Date, No., Payee, Payment account, Amount, Status) opening
  `/bill-payments/$id`, a single-vendor form with the bills it pays plus the vendor's other open bills, Save, Void.

## Edge cases

- **Applied invoice since voided:** A1 refuses to void an invoice with payments ("Void the payments first"), so it
  can't happen through the API. If an entry's invoice is missing, the row is kept read-only so the save can't drop
  it silently.
- **Open balance on edit:** for invoices the payment already pays, the editable open balance is the invoice's due
  amount plus this payment's entry (the engine checks the same thing under row locks).
- **Closing date:** the engine refuses an edit or void dated on or before the closing date (A1 closing date, password
  override not offered here); the form shows the engine's message.
- **Bank deposit / online refund:** a payment in a bank deposit or with a refund can't be voided; the engine message
  is shown. **Customer change** on edit is refused by the engine, so the field is read-only.
- **Permissions:** Edit needs `PaymentReceive`/`PaymentMade` Edit; Void needs Delete (the A1 rule); the buttons are
  hidden without them.
- **Concurrent void and edit:** serialised in the engine (`VoidedDocumentEditGuardSubscriber`).

## Test plan

- Vitest: engine wire tests (stubbed fetch) for each call; pure mapping and route-for-result tests; edit-mode
  allocation rules; component tests for the bill payments list and search groups.
- Invariants: new section "Ops M8 P6" in `accounting_invariants.py`: create two invoices and a payment, edit the
  amount and the invoices applied, void it; create a bill payment, edit, void; after each step check invoice/bill
  balances, A/R and A/P control balances against the documents, and that the trial balance balances.
- Playwright `e2e/m8-p6-find-fix.spec.ts` on a live slot: search by number finds the invoice and opens it; open a
  payment from All sales, edit the invoices applied, void it, check invoice balances; open a bill payment from the
  Bill payments list, edit, void, check the bill balance.

## Upstream files touched

None.
