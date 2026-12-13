# A5 Undeposited funds, bank deposits, unapplied payments

Workstream A5 [B5] in `ROADMAP.md`. Gap row B5 in `GAP_ANALYSIS.md`.

## Problem

The engine posts every payment received and sales receipt straight to the chosen cash/bank account. It seeds an
`Undeposited Funds` account (`slug undeposited-funds`, type `cash`), but nothing groups the payments sitting in it into
the single deposit line the bank statement shows. A payment must also apply to at least one invoice, so a customer
prepayment with no invoice yet can't be recorded, and an overpayment's credit can't be applied to a later invoice.

## How QuickBooks Online behaves (UX_PARITY_SPEC §3 Defaults, §3.3, §3.4, §3.15, §3.16)

- Receive payment and Sales receipt default **Deposit to = Undeposited Funds** ("Payments to deposit").
- **Bank deposit** (§3.15): pick the bank account and date; section 1 lists the payments waiting in Undeposited Funds
  (Received from, Date, Type, Payment method, Memo, Ref no., Amount) with checkboxes; section 2 "Add funds to this
  deposit" takes extra lines (Received from, Account, Description, Payment method, Ref no., Amount); footer has
  **Cash back goes to / memo / amount**; Total = selected + added − cash back.
- Deleting or voiding a deposit puts its payments back in Undeposited Funds. A deposited payment can't silently change
  amount or account.
- Receive payment: "Amount to credit" (amount received beyond what is applied) stays as a customer credit, listed in the
  Credits grid of a later Receive payment and applied to invoices there.
- Transfer (§3.16): from/to account, amount, date, memo.

## Decisions

- **Undeposited Funds account**: the engine's seeded account (found by slug). The migration inserts it for any tenant
  that lacks it (new orgs get it from the seed). Read endpoints never insert: `GET /ob/undeposited-funds` returns it
  or 404, and only the deposit write path falls back to creating it. The read endpoint returns it, so a client fills "Deposit to" with it by default. The server keeps the engine rule that the client sends
  `deposit_account_id` (no hidden server default).
- **Bank deposit** is a new Evenbooks document (`ob_bank_deposits` + lines) with its own GL reference type
  `BankDeposit`. Base currency only (the deposit account must be in the base currency); amounts are base-currency.
- **No edit** of a posted deposit in this release: void it and create a new one (QuickBooks allows edits; gap noted).
- **Void** follows A1: the document is kept, marked voided, and **reversing GL rows** are posted on the deposit's
  original date with note `Voided`. Original rows are never deleted. Its payments return to Undeposited Funds.
- **Delete** = void (if not already voided) plus a `deleted_at` flag that hides it from the list. The ledger keeps the
  original rows and their reversal (AGENTS rule 1: posted entries are never hard-deleted).
- **Transfers** already exist (`banking/transactions` types `TransferToAccount`/`TransferFromAccount`, cash, bank and
  credit-card accounts, balanced GL). Not duplicated. Transfers to other balance-sheet accounts stay a journal entry.
- **Unapplied payments** use the engine's existing behaviour: the payment credits A/R for its full amount, so the
  unapplied part is a credit balance on the customer's A/R. A5 allows a payment with **no invoice lines** (whole
  amount is credit), lists a customer's unapplied payments, and applies them to invoices later by adding invoice
  lines to the original payment through the engine's edit path. The GL does not change when credit is applied
  (Dr deposit / Cr A/R stays the full amount); only the invoices' paid amounts move.

## Data model (tenant migration `20261214120000_ob_bank_deposits.ts`)

- `ob_bank_deposits`: `id`, `deposit_account_id` FK accounts, `deposit_date`, `reference_no`, `memo`,
  `cash_back_account_id` FK accounts nullable, `cash_back_amount` DECIMAL(13,3), `cash_back_memo`, `total`
  DECIMAL(13,3), `currency_code`, `branch_id` nullable, `user_id`, `voided_at`, `void_reason`, `voided_by`,
  `deleted_at`, timestamps.
- `ob_bank_deposit_lines`: `id`, `deposit_id` FK cascade, `index`, `type` (`payment_received` | `sale_receipt` |
  `other`), `source_id` (payment or receipt id), `active_source_key` VARCHAR **unique** nullable (`payment_received:12`
  while the deposit is live, NULL once voided: a database-level guard against depositing one payment twice),
  `account_id` (Undeposited Funds for payment lines, the chosen account for other lines), `received_from_id` nullable
  contact, `description`, `payment_method`, `reference_no`, `amount` DECIMAL(13,3).
- Inserts the Undeposited Funds account if the tenant has none.

## API (module `modules/ob/BankDeposits`)

| Method | Path                                         | Notes                                                                              |
| ------ | -------------------------------------------- | ---------------------------------------------------------------------------------- |
| GET    | `/ob/undeposited-funds`                      | the account (found or created)                                                     |
| GET    | `/ob/undeposited-funds/items`                | payments + closed receipts in Undeposited Funds not in a live deposit              |
| GET    | `/ob/undeposited-funds/reconciliation`       | `{ledger_balance, items_total, difference}` (accrual GL vs. the items)             |
| GET    | `/ob/bank-deposits`, `/ob/bank-deposits/:id` | list (hides deleted, `?include_voided=false&page=&page_size=`, max 200) / detail   |
| POST   | `/ob/bank-deposits`                          | create and post                                                                    |
| POST   | `/ob/bank-deposits/:id/void`                 | `{reason?}`                                                                        |
| DELETE | `/ob/bank-deposits/:id`                      | void + hide                                                                        |
| GET    | `/ob/customers/:id/credits`                  | unapplied payments: `payment_received_id`, `amount`, `applied`, `unapplied`, total |
| POST   | `/ob/customer-credits/apply`                 | `{payment_received_id, entries: [{invoice_id, amount}]}`                           |

Create body: `deposit_account_id`, `deposit_date`, `reference_no?`, `memo?`, `branch_id?`,
`items: [{type: payment_received | sale_receipt, id}]`, `lines: [{account_id, amount, received_from_id?, description?,
payment_method?, reference_no?}]`, `cash_back_account_id?`, `cash_back_amount?`, `cash_back_memo?`.

Errors (400 unless noted): `BANK_DEPOSIT_NOT_FOUND` (404), `DEPOSIT_EMPTY`, `DEPOSIT_TOTAL_NOT_POSITIVE`,
`DEPOSIT_ACCOUNT_INVALID` (not bank/cash, or is Undeposited Funds), `DEPOSIT_ACCOUNT_CURRENCY_UNSUPPORTED`,
`DEPOSIT_LINE_ACCOUNT_INVALID` (missing, inactive, Undeposited Funds, the deposit account, A/R or A/P),
`DEPOSIT_LINE_AMOUNT_INVALID` (zero), `CASH_BACK_INVALID` (negative, more than the subtotal, or no/invalid account),
`UNDEPOSITED_ITEM_NOT_FOUND`, `UNDEPOSITED_ITEM_NOT_IN_UNDEPOSITED_FUNDS`, `UNDEPOSITED_ITEM_ALREADY_DEPOSITED`,
`UNDEPOSITED_ITEM_DUPLICATE`, `DEPOSIT_DATE_BEFORE_ITEM` (deposit dated before an included payment), `BANK_DEPOSIT_ALREADY_VOIDED`, engine `TRANSACTIONS_DATE_LOCKED` (financial lock on the
deposit date, for create and void). Payment/receipt guards: `TRANSACTION_DEPOSITED` (delete, or an edit that changes
the amount, moves it out of Undeposited Funds, or dates it after its deposit, while in a live deposit). Payments: `PAYMENT_AMOUNT_REQUIRED` (no
invoice lines and no positive amount), `PAYMENT_AMOUNT_LESS_THAN_APPLIED` (amount below the sum applied to invoices;
the engine accepted this and then marked invoices paid beyond the cash received). Credits:
`CREDIT_EXCEEDS_UNAPPLIED`, `CREDIT_EXCEEDS_INVOICE_DUE`, `CUSTOMER_CREDIT_NOT_FOUND`, plus the engine's invoice
checks. Apply locks the payment and invoices (FOR UPDATE) and edits the payment in the same transaction.

## Accounting entries (worked examples, base currency USD)

Setup: Undeposited Funds (UF), Checking, Sales, Interest income, Bank charges (expense).

1. Receive payment 300.00 on INV-1, deposit to UF (engine, unchanged): Dr UF 300.00 / Cr A/R (customer) 300.00.
2. Sales receipt 120.00, deposit to UF (engine, unchanged): Dr UF 120.00 / Cr Sales 120.00.
3. Bank deposit to Checking: both items + extra line "Interest income" 5.00, cash back 25.00 to Bank charges.
   Total = 300.00 + 120.00 + 5.00 − 25.00 = 400.00.

| account         | debit  | credit |
| --------------- | ------ | ------ |
| Checking        | 400.00 |        |
| Bank charges    | 25.00  |        |
| UF (payment)    |        | 300.00 |
| UF (receipt)    |        | 120.00 |
| Interest income |        | 5.00   |
| **total**       | 425.00 | 425.00 |

UF is back to 0.00 = the (now empty) undeposited list. A negative extra line (e.g. −2.00 fee to Bank charges) posts
as a debit to that account.

4. Void the deposit (any later date): reversing rows dated on the deposit date, note `Voided`: Dr UF 300.00,
   Dr UF 120.00, Dr Interest income 5.00 / Cr Checking 400.00, Cr Bank charges 25.00. UF = 420.00 again, and the
   payment and receipt are listed as undeposited.
5. Unapplied payment 200.00 from customer C with no invoice, to UF: Dr UF 200.00 / Cr A/R (C) 200.00. C's balance is
   −200.00 (credit). Later invoice INV-9 500.00 (Dr A/R 500.00 / Cr Sales 500.00); apply the credit: the payment gains
   the line INV-9 200.00. GL unchanged; INV-9 balance due 300.00; C's A/R balance 300.00.
6. Overpayment 350.00 against INV-1 (300.00 open): Dr UF 350.00 / Cr A/R 350.00; 50.00 is unapplied credit.

## Invariants (added to `scripts/evenbooks/accounting_invariants.py`)

- UF ledger balance (accrual basis) = sum of undeposited items (`/reconciliation` difference 0) before a deposit,
  after a deposit, after void.
- The deposit's GL nets to zero (debits = credits) and the bank account moves by the deposit total.
- After void, UF and the bank are back to their pre-deposit balances; trial balance still balances.
- Customer credit: unapplied amount listed; applying it cuts the invoice's due amount (and A/R aging, which reads
  open invoices) by the amount, while the A/R ledger balance is unchanged (it already netted the credit).
- A payment in a live deposit can't be deleted or have its amount changed.

## Edge cases

- Concurrency: payment/receipt rows are locked `FOR UPDATE` while depositing; the unique `active_source_key` stops
  two deposits holding the same payment even if two requests race.
- Draft (not closed) sales receipts have no GL and are not listed. Payments in a foreign currency deposited to UF
  count at their base-currency amount (`amount × exchange_rate`), which is what UF holds.
- Cash basis: the engine's cash-basis payment rows debit the deposit account only for the applied part, so on the
  cash basis an unapplied payment is not in UF until applied (existing engine behaviour, not changed here). The
  deposit rows are general (both bases).
- Journals or transfers posted directly to UF bypass the item list; `/reconciliation` shows the difference.
- A1 (void of payments/receipts, PR #7) is not merged; once it is, voiding a deposited payment must be blocked the
  same way delete is (`TRANSACTION_DEPOSITED`), and A1's reversal helper can replace this module's own.

## Test plan

- Jest: GL builder (balanced, cash back, negative lines, reversal), total/validation rules, guard subscriber
  (deposited payment edit/delete, payment amount rules), credit application merge.
- Live: invariants script A5 section against a fresh org; curl the endpoints.

## Upstream files touched

- `modules/App/App.module.ts`: register the module.
- `modules/PaymentReceived/commands/CreatePaymentReceived.serivce.ts`, `EditPaymentReceived.service.ts`: skip the
  invoice-ids check when there are no invoice lines (unapplied payment).
- `modules/PaymentReceived/commands/PaymentReceivedValidators.service.ts`: fix the engine's over-apply bug (old lines of
  every invoice were added back to each invoice's due amount on edit).
- `EditPaymentReceived.service.ts` + `PaymentReceived.application.ts`: optional caller transaction.
- `modules/BankingTransactions/constants.ts` + `i18n/en/transaction_type.json`: `BankDeposit` label for GL reports.
