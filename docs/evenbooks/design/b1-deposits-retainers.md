# B1 Deposits and retainers

Workstream B1 [S4] in `ROADMAP.md` (Milestone 4). Gap row S4 in `GAP_ANALYSIS.md`. Builds on A5
(`design/a5-undeposited-funds.md`): Undeposited Funds, bank deposits, unapplied payments.

## Problem

A business often takes money before it has done the work: a retainer for legal or consulting work, a booking deposit
for an event. Until the work is invoiced that money is not revenue. It is owed back to the customer, so it is a
liability. Later it is applied to the final invoice, or the unused part is refunded.

The engine seeds `Unearned Revenue` / `Revenue Received in Advance` liability accounts but nothing uses them. A5 added
unapplied payments, which park prepayments as a credit on A/R. That is one QuickBooks way of doing it, but it hides
the liability inside A/R. There is no Deposit field on the invoice, and no refund of an unused prepayment.

## How QuickBooks Online behaves (UX_PARITY_SPEC §3.1, §3.3, §3.4, Settings → Sales "Deposit")

QuickBooks Online users record money taken up front in one of three ways:

1. **Deposit field on the invoice** (Settings → Sales form content → Deposit on). The invoice footer reads Total ·
   **Deposit** · **Balance due**. QuickBooks records the deposit as money received against that invoice, into the
   chosen deposit account.
2. **Retainer held as a liability.** The accountant-recommended workflow: a "Customer deposits" Other Current
   Liability account. The retainer is recorded when received (Dr bank/Undeposited Funds, Cr Customer deposits). It
   is applied when the final invoice is raised (Dr Customer deposits, Cr A/R), and an unused balance is refunded by
   check (Dr Customer deposits, Cr bank). Customer deposits appears on the balance sheet.
3. **Receive payment with no invoice**, so the money becomes a credit on A/R. A5 already covers this
   (`/ob/customers/:id/credits`, `/ob/customer-credits/apply`).

## Decisions

- **Customer deposit (retainer)** is a new Evenbooks document with its own GL reference types, in
  `modules/ob/CustomerDeposits`. It covers way 2. One document = money received. Applications to invoices and
  refunds are **allocations** against it. Remaining = amount − live allocations.
- **Liability account**: the client may pick any active Other Current Liability account. The default is the account
  with slug `customer-deposits`, named "Customer Deposits". It is created on the first write if missing, the same
  way A5's `ensureAccount` does it. Read endpoints never create it. No seed edit and no migration insert, so the
  A5 "migration runs before seed" duplicate trap can't happen.
- **Deposit to**: bank, cash or Undeposited Funds (default UF, as QuickBooks does). A retainer received into UF is a
  **new A5 undeposited item type `customer_deposit`**. It is listed in `/ob/undeposited-funds/items`, can be selected
  in a bank deposit, and counts in the UF reconciliation. A5 gets a small source registry for this (Evenbooks code,
  not upstream). It is not wired into A5 by name.
- **Apply to invoice** marks the invoice paid through the engine's own column (`SaleInvoice.changePaymentAmount`,
  the same call payments use). So due amount, invoice status, A/R aging and the engine's "amount below paid"
  check on invoice edit all work unchanged. The GL is posted by B1 (`CustomerDepositApplication`), with the
  customer as contact on the A/R row.
- **Deposit field on the invoice** (way 1) is composed in the web app as an engine payment received applied to the
  new invoice. The accounting is identical to receiving a payment, so there's no new server document. The invoice
  form shows Total · Deposit · Balance due.
- **Void, never delete.** Each document and allocation can be voided: reversing GL rows on the original date with
  note `Voided`, originals kept (AGENTS rule 1, same as A5). Delete of a deposit = void + `deleted_at` (hidden).
  Voiding an application gives the amount back to both the invoice and the retainer. A deposit can be voided only
  when it has no live allocations and is not in a live bank deposit.
- **Base currency only** (like A5 bank deposits): customer, accounts and invoices must be in the base currency.
- **Locking**: the engine's financial transactions lock is checked on every create and void date.

## Data model (tenant migration `20261216120000_ob_customer_deposits.ts`)

- `ob_customer_deposits`: `id`, `customer_id` FK contacts, `deposit_date`, `reference_no`, `payment_method`, `memo`,
  `deposit_account_id` FK accounts, `liability_account_id` FK accounts, `amount` DECIMAL(13,3), `currency_code`,
  `branch_id`, `user_id`, `voided_at`, `voided_by`, `void_reason`, `deleted_at`, timestamps.
- `ob_customer_deposit_allocations`: `id`, `deposit_id` FK, `type` (`invoice` | `refund`), `invoice_id` nullable FK
  sales_invoices, `account_id` nullable (refund paid from), `date`, `amount` DECIMAL(13,3), `reference_no`, `memo`,
  `user_id`, `voided_at`, `voided_by`, `void_reason`, timestamps.

## API (module `modules/ob/CustomerDeposits`)

| Method | Path                                        | Notes                                                                                |
| ------ | ------------------------------------------- | ------------------------------------------------------------------------------------ |
| GET    | `/ob/customer-deposits/settings`            | `{liability_account}` (the default account, or null)                                 |
| GET    | `/ob/customer-deposits`                     | `?customer_id=&include_voided=&only_open=&page=&page_size=` (max 200), hides deleted |
| GET    | `/ob/customer-deposits/:id`                 | with `allocations`, `applied`, `refunded`, `remaining`, `status`                     |
| POST   | `/ob/customer-deposits`                     | receive a retainer                                                                   |
| POST   | `/ob/customer-deposits/:id/apply`           | `{date, entries: [{invoice_id, amount}]}`                                            |
| POST   | `/ob/customer-deposits/:id/refund`          | `{date, account_id, amount, reference_no?, memo?}`                                   |
| POST   | `/ob/customer-deposits/:id/void`            | `{reason?}`                                                                          |
| DELETE | `/ob/customer-deposits/:id`                 | void + hide                                                                          |
| POST   | `/ob/customer-deposit-allocations/:id/void` | void one application or refund                                                       |
| GET    | `/ob/customer-deposit-allocations`          | `?invoice_id=` live applications to an invoice (invoice view "Deposit applied")      |

Create body: `customer_id`, `deposit_date`, `amount`, `deposit_account_id`, `liability_account_id?`,
`reference_no?`, `payment_method?`, `memo?`, `branch_id?`.

Status: `open` (remaining = amount), `partially_applied`, `closed` (remaining 0), `voided`.

Errors (400 unless noted): `CUSTOMER_DEPOSIT_NOT_FOUND` (404), `CUSTOMER_DEPOSIT_ALLOCATION_NOT_FOUND` (404),
`CUSTOMER_DEPOSIT_CUSTOMER_INVALID`, `CUSTOMER_DEPOSIT_AMOUNT_INVALID` (≤ 0 or more than 3 decimals),
`CUSTOMER_DEPOSIT_ACCOUNT_INVALID` (deposit to not bank/cash/UF, or inactive),
`CUSTOMER_DEPOSIT_LIABILITY_ACCOUNT_INVALID` (not an active Other Current Liability),
`CUSTOMER_DEPOSIT_CURRENCY_UNSUPPORTED`, `CUSTOMER_DEPOSIT_EXCEEDS_REMAINING`,
`CUSTOMER_DEPOSIT_INVOICE_INVALID` (missing, other customer, draft, other currency),
`CUSTOMER_DEPOSIT_EXCEEDS_INVOICE_DUE`, `CUSTOMER_DEPOSIT_DATE_INVALID` (allocation dated before the deposit or the
invoice), `CUSTOMER_DEPOSIT_REFUND_ACCOUNT_INVALID` (not bank/cash, or UF), `CUSTOMER_DEPOSIT_ALREADY_VOIDED`,
`CUSTOMER_DEPOSIT_ALLOCATION_ALREADY_VOIDED`, `CUSTOMER_DEPOSIT_HAS_ALLOCATIONS`, A5 `TRANSACTION_DEPOSITED` (void
while in a live bank deposit), `INVOICE_HAS_CUSTOMER_DEPOSITS` (engine invoice delete, or an edit that changes the
customer, while applications are live), engine `TRANSACTIONS_DATE_LOCKED`.

## Accounting entries (worked examples, USD base)

Accounts: Undeposited Funds (UF), Checking, Customer Deposits (CD, liability), A/R, Sales.

1. **Retainer received** 1,000.00 from Lakeside Studio into UF:

   | account                | debit    | credit   |
   | ---------------------- | -------- | -------- |
   | UF                     | 1,000.00 |          |
   | CD (contact: customer) |          | 1,000.00 |

   The balance sheet shows liability CD 1,000.00. P&L unchanged. UF items list the retainer (type `customer_deposit`).

2. **Bank deposit** (A5) of that retainer to Checking: Dr Checking 1,000.00 / Cr UF 1,000.00.
3. **Final invoice** INV-7 1,500.00 (engine): Dr A/R 1,500.00 / Cr Sales 1,500.00.
4. **Apply** 1,000.00 of the retainer to INV-7:

   | account                 | debit    | credit   |
   | ----------------------- | -------- | -------- |
   | CD (contact: customer)  | 1,000.00 |          |
   | A/R (contact: customer) |          | 1,000.00 |

   INV-7 `payment_amount` += 1,000.00 → balance due 500.00. CD 0.00. A/R 500.00. Revenue was recognised once, by the
   invoice (step 3).

5. **Partial use + refund.** Retainer 800.00, applied 600.00 to an invoice. The unused 200.00 is refunded from
   Checking: Dr CD 200.00 / Cr Checking 200.00. Remaining 0.00, status `closed`.
6. **Void the application** in step 4: reversing rows dated on the application date, note `Voided`: Dr A/R
   1,000.00 / Cr CD 1,000.00. INV-7 balance due back to 1,500.00, retainer remaining 1,000.00.
7. **Void the retainer** (no live allocations, not deposited): Dr CD 1,000.00 / Cr UF 1,000.00.
8. **Invoice Deposit field** (way 1): invoice 900.00 with Deposit 250.00 to UF. Engine invoice Dr A/R 900.00 / Cr
   Sales 900.00. Engine payment Dr UF 250.00 / Cr A/R 250.00. Balance due 650.00.

Each journal balances. Amounts are handled as integer milli-units (DECIMAL(13,3)), never floats.

## Invariants (section `B1` in `scripts/evenbooks/accounting_invariants.py`)

- Retainer received: the CD account balance equals the sum of open retainer remainders, UF reconciliation difference
  is 0, the retainer is listed in UF items, and the trial balance balances.
- A bank deposit of the retainer empties UF of it.
- Apply: invoice due falls by the amount, A/R ledger falls by the amount, CD falls by the amount, P&L income unchanged.
- Over-apply (more than remaining, more than the invoice due) rejected.
- Refund: CD and bank fall by the refund, and the remaining amount ends at 0.
- Void of an application restores the invoice due and CD. Void of a deposit with live allocations is rejected.
  Deleting an invoice with a live application is rejected.
- Balance sheet balances at the end.

## Edge cases

- Concurrency: apply, refund and void lock the deposit row (`FOR UPDATE`) and the invoice rows. Remaining is
  re-read under the lock.
- Cash basis: the B1 rows are general basis (both bases). The engine's cash-basis revenue is recognised by payment
  GL rows only, so on the cash basis an invoice settled by a retainer shows no revenue. This is a known gap (the
  same class as A5's cash-basis note), recorded in KNOWN_ISSUES.
- Invoice void (A1, not merged): once it lands, voiding an invoice with live applications must be blocked like
  delete. B1 blocks engine delete and customer change through `saleInvoice.onDeleting` / `onEditing`.
- Invoice edit that lowers the total below paid (including retainer applications) is already rejected by the
  engine (`INVOICE_AMOUNT_SMALLER_THAN_PAYMENT_AMOUNT`).
- The engine invoice "payments" tab lists engine payments only. Applications are listed by
  `/ob/customer-deposit-allocations?invoice_id=`.
- Invoice Deposit field: the invoice is saved first, then the payment. If the payment fails the invoice stays saved
  and the form reports that the deposit was not recorded (no silent loss). The field shows on new invoices only.

## Test plan

- Jest (pure): GL builders for receipt, application and refund (balanced, contact on A/R and CD rows, reversal),
  remaining/status maths, allocation validation (exceeds remaining, exceeds due, dates, amount precision).
- Jest (service with fakes): invoice guard subscriber (delete blocked, customer change blocked, amount change
  allowed), A5 source registry (retainer listed, locked item for deposit).
- Live: invariants `B1` section on a fresh org; curl the endpoints.
- Web: Vitest for the payload builders and remaining maths, plus the engine source paths with a stubbed fetch.
  Playwright: receive a retainer, apply it to an invoice, refund the rest. An invoice with a Deposit shows
  balance due.

## Upstream files touched

- `modules/App/App.module.ts`: register the module.
- `modules/BankingTransactions/constants.ts` + `i18n/en/transaction_type.json`: labels for the three GL reference
  types.

Evenbooks (A5) files extended: `ob/BankDeposits` gains the `customer_deposit` item type through a source registry.
