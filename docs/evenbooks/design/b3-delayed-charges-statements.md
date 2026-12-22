# B3 Delayed charges and credits; customer statements

Workstream B3 [S7, S10] in `ROADMAP.md`. Gap rows S7 and S10 (and risk 6) in `GAP_ANALYSIS.md`.

## Problem

- **S7.** The engine has no non-posting sales document apart from estimates. Businesses record charges (damage, fuel,
  extra hours) and credits (goodwill, returned deposits) against a customer before they invoice, then pull them onto the
  next invoice. Imported QuickBooks files carry open delayed charges.
- **S10.** There is no customer statement: no balance-forward, open-item or transaction statement, and no PDF.

## How QuickBooks Online behaves (UX_PARITY_SPEC §3.1, §3.7, §3.8, customer centre)

- **Delayed charge / delayed credit** (§3.7): Customer, date, No., invoice-style grid, memo, total. It posts **nothing**.
  It appears in the invoice's "Add to invoice" drawer for that customer; adding it puts its lines on the invoice (credit
  lines negative). Status Open → Closed once used. Removing the lines from the invoice, or deleting the invoice, re-opens it.
- **Statement** (§3.8): type (Balance forward · Open item · Transaction statement), statement date, start/end date
  (balance forward and transaction), customer balance status filter (All · Open · Overdue). Saving creates a
  non-posting Statement record in the customer's transaction list. The PDF can show an aging table (Current, 1–30,
  31–60, 61–90, 90+).

## Decisions

### Delayed charges and credits (module `modules/ob/DelayedTransactions`)

- One document type `ob_delayed_transactions` with `type` = `charge` | `credit`, and its own line table. It never writes
  `accounts_transactions` or `items_entries`, so no report, inventory or ledger code sees it (no GL impact by construction).
- Lines are stored positive (`quantity`, `rate`, `amount = quantity × rate`). The sign comes from the type: on an invoice,
  a charge line is `rate`, a credit line is `-rate`.
- **Pulling onto an invoice** is done through two Evenbooks wrappers of the engine's invoice create/edit:
  `POST /ob/sale-invoices` and `PUT /ob/sale-invoices/:id` take the engine's invoice body plus
  `delayed_transaction_ids`. The wrapper appends each delayed transaction's lines to `entries` (server-side, so the
  client cannot change them in transit) and calls the engine service with no outer transaction (A6 pool gotcha). The ids
  travel to the engine events through a `WeakMap` keyed by the DTO object (the engine passes the same object to its
  events). Inside the engine's own transaction:
  - `onCreating`/`onEditing` (`suppressErrors: false`): lock the delayed rows `FOR UPDATE`, require them open, for the
    invoice's customer, unchanged since the wrapper read them (`updated_at`), and the invoice total ≥ 0.
  - `onCreated`/`onEdited`: mark them `closed` with `invoice_id`. A concurrent second invoice waits on the lock and then
    fails `DELAYED_TRANSACTION_NOT_OPEN`, and its whole invoice rolls back.
- **Un-linking** (works for any client, including the plain engine `PUT /sale-invoices/:id` and `DELETE`):
  - invoice deleted (draft) or voided (A1, posted) → every linked delayed transaction re-opens (`invoice_id` NULL, status `open`);
  - invoice customer changed → all of them re-open;
  - invoice edited → the engine re-creates entries without stable ids, so links are re-checked by **matching**: for each
    linked delayed transaction (oldest first), every one of its lines must still match an unused invoice line with the
    same item (or, for item-less lines, the same description) and the same sign. Quantity/rate edits keep the link
    (QuickBooks keeps the link when a pulled line's amount changes). A delayed transaction with a line that no longer
    matches re-opens. Limitation: if the invoice also has an unrelated line for the same item, deleting the pulled line
    is not detected; delete the unrelated line too or edit through the wrapper. Documented in KNOWN_ISSUES-style note below.
- A closed delayed transaction cannot be edited or deleted (`DELAYED_TRANSACTION_CLOSED`). Open ones can be deleted
  outright: they are non-posting, so the "never hard-delete posted entries" rule does not apply.
- Delayed **credit** lines cannot use an inventory item (`DELAYED_CREDIT_INVENTORY_ITEM`): a negative-rate inventory line
  would still relieve stock on the invoice. Every line needs a sellable product/service (the invoice line takes its income account from it; item-less
  invoice lines would need an account the delayed document doesn't carry).
- Numbers: optional free-text `transaction_no`; unique per type when given.

### Statements (module `modules/ob/Statements`)

All amounts are in the **base currency**, computed from the A/R ledger (`accounts_transactions` rows on accounts of
type `accounts-receivable` with `contact_id` = the customer, general + accrual basis). That is the source the engine's
Customer Balance Summary uses, so a statement's ending balance equals that report's customer row by construction.

- **Balance forward** (start, end): opening line = A/R balance before `start_date`; one line per A/R transaction in the
  range (ledger rows grouped by reference type/id), with signed amount and running balance; ending balance = A/R balance
  at `end_date`.
- **Transaction statement** (start, end): the same transactions as balance forward with **no** balance-forward line;
  columns Amount / Received (charges vs. payments and credits) and a running balance that starts at the opening balance
  so the last row still equals the ending balance. (QuickBooks shows the same activity list; the running column is what
  keeps it tied out.)
- **Open item** (statement date): delivered invoices with `due_amount > 0`, dated on or before the statement date, plus
  open credits: unapplied payments (A5 customer credits) and credit memos with credit remaining. Each line shows date,
  number, due date, original amount, open balance. Total = sum. `reconciliation.difference` reports the gap to the A/R
  ledger balance at the statement date (0 when nothing posted after the statement date affects those documents; the
  invariant runs at today's date). Open balances are current state, so a past statement date reflects later payments
  (documented limitation; QuickBooks behaves the same way for open-item statements printed later).
- Every type returns an **aging table** (Current, 1–30, 31–60, 61–90, 91+ days past due as of the end/statement date)
  computed from the open invoices, plus `unapplied_credits`; aging buckets sum + credits = open-item total. For
  invoices, payments and credit memos that total equals the A/R aging summary for the customer, which puts each credit in
  the bucket of its own date.
- **Statement records**: `POST /ob/statements` saves one non-posting `ob_statements` row per selected customer with the
  parameters and the ending balance snapshot (QuickBooks' "Statement" in the transaction list). Records can be listed,
  re-rendered (recomputed live) and printed.
- **PDF**: rendered with the existing `renderFinancialSheetTemplateHtml` (`@bigcapital/pdf-templates`) and Gotenberg via
  `ChromiumlyTenancy`, like the financial reports. No new template package code. Email/batch send is deferred.

## Data model (tenant migration `20261215120000_ob_delayed_transactions_statements.ts`)

- `ob_delayed_transactions`: `id`, `type` (`charge`|`credit`), `customer_id` FK contacts, `transaction_date`,
  `transaction_no` nullable, `memo`, `total` DECIMAL(13,3), `currency_code`, `status` (`open`|`closed`), `invoice_id`
  nullable (FK sales_invoices, no cascade), `closed_at`, `user_id`, timestamps. Index (customer_id, status).
- `ob_delayed_transaction_lines`: `id`, `delayed_transaction_id` FK cascade, `index`, `item_id` nullable, `description`,
  `quantity` DECIMAL(13,3), `rate` DECIMAL(13,3), `amount` DECIMAL(13,3).
- `ob_statements`: `id`, `customer_id` FK contacts, `statement_type`, `statement_date`, `start_date`, `end_date`,
  `ending_balance` DECIMAL(13,3), `currency_code`, `user_id`, timestamps.

## API

| Method | Path                                   | Notes                                                                  |
| ------ | -------------------------------------- | ---------------------------------------------------------------------- |
| GET    | `/ob/delayed-transactions`             | `?customer_id&type&status&page&page_size` (max 200)                    |
| GET    | `/ob/delayed-transactions/:id`         | with lines                                                             |
| POST   | `/ob/delayed-transactions`             | `{type, customer_id, transaction_date, transaction_no?, memo?, lines}` |
| PUT    | `/ob/delayed-transactions/:id`         | open only                                                              |
| DELETE | `/ob/delayed-transactions/:id`         | open only                                                              |
| POST   | `/ob/sale-invoices`                    | engine invoice body + `delayed_transaction_ids`                        |
| PUT    | `/ob/sale-invoices/:id`                | engine invoice edit body + `delayed_transaction_ids` (adds more)       |
| GET    | `/ob/customers/:id/statement`          | preview JSON: `statement_type, statement_date, start_date, end_date`   |
| GET    | `/ob/customers/:id/statement/pdf`      | preview PDF, same query                                                |
| GET    | `/ob/statements/recipients`            | customers + balance, `customer_balance_status` all/open/overdue        |
| POST   | `/ob/statements`                       | save records for `customer_ids` (or the filter)                        |
| GET    | `/ob/statements`, `/ob/statements/:id` | list (`?customer_id`) / detail (recomputed statement)                  |
| GET    | `/ob/statements/:id/pdf`               | PDF of a saved statement                                               |

Errors (400 unless noted): `DELAYED_TRANSACTION_NOT_FOUND` (404), `DELAYED_TRANSACTION_CLOSED`,
`DELAYED_TRANSACTION_NOT_OPEN`, `DELAYED_TRANSACTION_CUSTOMER_MISMATCH`, `DELAYED_TRANSACTION_CHANGED`,
`DELAYED_TRANSACTION_DUPLICATE`, `DELAYED_TRANSACTION_NO_EXISTS`, `DELAYED_LINES_REQUIRED`, `DELAYED_LINE_INVALID`
(non-positive quantity/rate, no product/service, unknown or non-sellable item), `DELAYED_CREDIT_INVENTORY_ITEM`,
`DELAYED_CREDIT_EXCEEDS_INVOICE` (invoice total would be negative), `STATEMENT_NOT_FOUND` (404),
`STATEMENT_DATE_RANGE_INVALID` (start after end, or missing for balance forward/transaction), `CUSTOMER_NOT_FOUND` (404).

## Accounting entries (worked example, USD)

Customer C. Item "Staffing hour" (service, sells to Sales).

1. Delayed charge DC-1: 2 × 50.00 = 100.00. **No GL rows.** A/R and Sales unchanged; C's balance unchanged.
2. Delayed credit DCR-1: 1 × 30.00 = 30.00. **No GL rows.**
3. Invoice INV-1 with own line 1 × 200.00, pulling DC-1 and DCR-1: lines 200.00 + 100.00 − 30.00 = 270.00.

| account   | debit  | credit |
| --------- | ------ | ------ |
| A/R (C)   | 270.00 |        |
| Sales     |        | 200.00 |
| Sales     |        | 100.00 |
| Sales     |        | −30.00 |
| **total** | 270.00 | 270.00 |

(The engine writes each invoice line as its own income row; the credit line is a negative credit, i.e. it reduces
Sales by 30.00.) DC-1 and DCR-1 are closed with `invoice_id` = INV-1.

4. Delete INV-1: the engine removes its GL rows; DC-1 and DCR-1 re-open.

**Statement** for C, balance forward 1 Dec–31 Dec, with an opening invoice of 100.00 on 20 Nov, INV-1 270.00 on 5 Dec,
a payment of 150.00 on 10 Dec and an unapplied payment of 40.00 on 12 Dec: opening 100.00; +270.00 → 370.00;
−150.00 → 220.00; −40.00 → 180.00. Ending 180.00 = Customer Balance Summary (C, as of 31 Dec). Open item at 31 Dec:
open invoices (100.00 − 150.00 applied first … per actual applications) minus the 40.00 credit = 180.00.

## Invariants (added to `scripts/evenbooks/accounting_invariants.py`, section B3)

- Creating delayed charges/credits leaves the trial balance, A/R aging and customer balance unchanged.
- An invoice pulling them has total = own lines + charges − credits; the delayed docs close and link; TB balances.
- Deleting that invoice re-opens them; editing it to drop a pulled line re-opens only that document.
- A closed delayed transaction cannot be pulled again or edited.
- Statement (all three types): ending balance == Customer Balance Summary row for the customer == open-item total;
  aging buckets + credits == the customer's A/R aging total == ending balance; balance-forward
  opening + activity == ending. Includes an A5 unapplied payment.
- `GET /ob/customers/:id/statement/pdf` returns a PDF (`%PDF`).

## Edge cases

- Foreign-currency customers: delayed documents carry the customer's currency; statements are in base currency (ledger).
- Draft invoices have no GL and are not on statements or open-item lists.
- Write-offs and credit-note refunds appear on balance-forward/transaction statements as ledger activity.
- A delayed transaction for one customer can't be pulled onto another customer's invoice.
- A1 (void) is merged: voiding an invoice re-opens its delayed documents like delete does (`ob.document.voided` listener).

## Test plan

- Jest unit: line building (signs, indexes), link matching rule, statement builders (balance forward running balance,
  transaction columns, aging buckets, open-item totals), validation helpers.
- Jest e2e (server `test/`): module wiring of the new controllers (auth-guarded routes exist).
- Live: invariants B3 section on a fresh org, plus a scripted end-to-end statement-equals-A/R check.

## Upstream files touched

- `modules/App/App.module.ts`: register the two modules.
