# M8 G38: file import for more transaction types (first slice)

Gap row G38 in `design/m8-classic-readiness.md` (team Ops, import). Builds on M1 (`m1-csv-import.md`,
`m1-import-web.md`); code in `packages/server/src/modules/ob/Migration/` and `packages/web/src/features/import/`.

## Problem

Import data covers accounts, customers, vendors, items, open invoices and unpaid bills. A switching user also has
journal entries, expenses, estimates, sales receipts and credit memos to bring over, and today must key them in.

## What upstream already has

The engine `Import` module (`modules/Import/`) has importables for expenses, manual journals, estimates, credit
notes, payments received, bill payments, vendor credits and item categories (sales receipts are marked importable
in their meta but the upload flow is generic). It is a stateful upload → manual column mapping → preview → process
flow over files on disk, keyed on engine ids and engine column names, and is not idempotent. We keep using the
engine's **create/edit application services** (the same commands its importables call), resolved with
`ModuleRef` `strict: false` as `RecurringTransactions/TxnEngineBindings.ts` does, so no engine module changes, and
add the M1 layer: QuickBooks column aliases, name-based references, multi-line grouping, dry run, external ids.

## Slice

This PR: **journal entries, expenses, estimates, sales receipts, credit memos**. Follow-ups (G38 stays ◐):
payments received, bill payments, vendor credits (needs an A6 entity type), item categories, tax rates.

## API

Same routes as M1, new `:resource` values: `POST /api/ob/migration/qbo/:resource/dry-run|commit` with
`journal-entries`, `expenses`, `estimates`, `sales-receipts`, `credit-memos`. Same body (multipart `file` or JSON
`content`), `source` namespace, response shapes, `IMPORT_VALIDATION_FAILED` and `skip_invalid` behaviour.
Permissions as M1: dry run needs View, commit needs Create and Edit, on the engine subject of the type
(ManualJournal, Expense, SaleEstimate, SaleReceipt, CreditNote). No new routes.

## File layout

One row per line. Rows with the same number are one transaction; a row with no number and no date continues the
transaction above (that is how QuickBooks report exports such as the Journal report lay lines out). Header columns
(date, name, memo, accounts) are read from the transaction's first row; a later row with a different non-empty
value is an error (`HEADER_CONFLICT`). Columns (case/punctuation-insensitive aliases):

| Type            | Transaction columns                                                                         | Line columns                                                |
| --------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Journal entries | `Journal no`/`Num`\*, `Date`\*, `Memo`, `Transaction type`                                  | `Account`\*, `Debit(s)`, `Credit(s)`, `Description`, `Name` |
| Expenses        | `Ref no`/`Num`, `Date`/`Payment date`\*, `Payment account`\*, `Payee`, `Memo`               | `Expense account`/`Category`\*, `Amount`\*, `Description`   |
| Estimates       | `Estimate no`/`Num`\*, `Customer`\*, `Date`\*, `Expiration date`, `Memo`                    | `Product/Service`\*, `Description`, `Qty`, `Rate`, `Amount` |
| Sales receipts  | as estimates, plus `Deposit to`\* (a current-asset account, e.g. bank or undeposited funds) | as estimates                                                |
| Credit memos    | as estimates (no expiration)                                                                | as estimates                                                |

Names resolve like M1: accounts and customers by full name (`Parent:Child`), then a unique leaf name; vendors and
items by name. A journal `Name` resolves to a customer or a vendor (ambiguous → error). An expense without a number
gets the key `date|payee|payment account|total`.

## Validation (dry run = commit's first step, nothing is written)

- Money is parsed to integer cents (M1 `parseMoneyToCents`), quantities to integer units of 1/10,000, and every
  sum or `qty × rate` is integer arithmetic. More than 2 decimals in a rate or amount, or 4 in a quantity, is an
  error, never silently rounded. Amounts go to the engine as `cents / 100`.
- Journal entry: at least two lines, each with exactly one positive debit or credit, and total debits = total
  credits in cents (`JOURNAL_UNBALANCED`). A/R and A/P lines need a `Name` (`CONTACT_REQUIRED`). A `Transaction
type` other than Journal Entry is `UNSUPPORTED_TRANSACTION_TYPE`.
- Expense: every line amount > 0; the payment account must be of a type the engine accepts for expenses
  (`SUPPORTED_EXPENSE_PAYMENT_ACCOUNT_TYPES`: cash, bank, credit card, other current / non-current / fixed asset).
  A sales receipt's `Deposit to` must be a current asset (the engine rule).
- Sales documents: the item must exist and be sellable; `Amount`, when given with `Rate`, must equal `qty × rate` to
  the cent (`LINE_AMOUNT_MISMATCH`); with only `Amount`, rate = amount / qty must be exact to the cent. Sales tax,
  discounts and classes/locations are not read (out of scope; a non-empty tax column is a warning).
- A number already used by a document not linked to this import is an error (`DOCUMENT_NUMBER_EXISTS`).
- A transaction dated on or before the M2 opening-balance date is a **warning** ("balances may be counted twice"):
  history before conversion normally lives in the opening balances, but the user may import it on purpose instead.

- A continuation row is skipped as a report subtotal only when it has no account/item, description, qty or rate,
  and its money is either empty or, for journals only, exactly equal (in integer cents) to the entry's running
  totals (debit = the sum of the debits and credit = the sum of the credits). So journal total rows are recognised:
  the per-transaction total rows of a QuickBooks Journal report import as they are, and a real line wrongly dropped
  would leave the entry unbalanced (`JOURNAL_UNBALANCED`). For other types (expenses, sales documents), remove
  unlabelled total rows before importing; otherwise they are reported as lines without an account or item
  (`ACCOUNT_NOT_FOUND` / `ITEM_NOT_FOUND`), so money is never dropped silently. Rows labelled "Total ..." are
  recognised as total rows for every type. A "Total ..." value in a line column (an item named "Total care") is
  data, not a total row.
- A/R lines need a customer and A/P lines a vendor (`CONTACT_TYPE_MISMATCH`); inactive accounts and items are refused
  (`ACCOUNT_INACTIVE`, `ITEM_INACTIVE`); qty × rate and totals must stay safe integers (`AMOUNT_TOO_LARGE`); the
  journal number `OPENING-BALANCE` (any case) is reserved for the M2 journal (`NUMBER_RESERVED`).

## Posting (through the engine, so its rules apply)

Each transaction is upserted through A6 `ExternalIdsService.upsert` (claim protocol, gate) with the engine's create
or edit command, so closing date, account-type, contact and balancing rules all run as on the normal routes.
Journal entries and expenses are published, sales receipts closed and credit memos opened (posted); estimates are
non-posting. Worked example (invariant fixture): JE-1 Dr Office Supplies 120.50 / Cr Checking 120.50; JE-2
Dr Checking 300.00 / Cr Sales 250.00 / Cr Other Income 50.00; expense EXP-1 Cr Checking 75.25 /
Dr Office Supplies 50.00 + Dr Meals 25.25; sales receipt SR-1 2 × 40.00 Dr Checking 80.00 / Cr Sales 80.00; credit
memo CM-1 1 × 15.00 Dr Sales 15.00 / Cr A/R 15.00. Every set balances; the trial balance balances.

## Duplicates and re-runs

External id = `source` + type + key (number, or the derived expense key). Committing the same file again edits the
same records through the engine (no duplicates, counts unchanged). Two rows with the same number are lines of one
transaction, never two transactions.

## Follow-ups

- Large files: a commit runs every transaction in one request; a file near the 50,000-row limit can outlast the
  proxy timeout. Re-running is safe, but a background job with progress is the proper fix.

## Web

The Import data hub gets a "Transactions" group with five cards after the open-items steps; the wizard is reused
(upload → check → import). Line-based types show one preview row per transaction (number, date, name, lines,
total). Files: `features/import/*` and `data/engine/qboImport.ts` only (resource list widened).

## Tests

Jest: column aliasing, grouping and continuation rows, header conflicts, money/qty precision, journal balance,
A/R contact, sellable items, document-number collisions, opening-date warning, commit through mocked engine
services (create then edit on re-run). e2e spec `test/ob-migration-transactions.e2e-spec.ts` (live stack).
Invariants (`# ---- Ops M8 G38 ----`): fresh company, dry run then commit each fixture, re-commit changes nothing,
each imported journal and expense balances, trial balance balances, expected account balances.

## Upstream files touched

None.

## Slice 2: payments, vendor credits, item categories, tax rates, and slice-1 follow-ups

Same routes and response shapes; new `:resource` values `payments-received`, `bill-payments`, `vendor-credits`,
`item-categories`, `tax-rates`. Permissions: dry run View, commit Create and Edit, on the engine subject
(PaymentReceive, PaymentMade, VendorCredit, Item for categories as the engine's category routes do, TaxRate).

### Columns (\* = required; aliases case/punctuation-insensitive)

| Type              | Transaction columns                                                                                        | Line columns                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Payments received | `Payment no`/`Num`, `Payment date`/`Date`\*, `Customer`\*, `Deposit to`\*, `Ref no`/`Reference no`, `Memo` | `Invoice no`/`Applied to`\*, `Amount`/`Amount applied`\*          |
| Bill payments     | `Payment no`/`Num`/`Check no`, `Payment date`/`Date`\*, `Vendor`/`Payee`\*, `Payment account`\*, `Memo`    | `Bill no`/`Applied to`\*, `Amount`/`Amount applied`\*             |
| Vendor credits    | `Vendor credit no`/`Num`\*, `Vendor`\*, `Date`\*, `Ref no`, `Memo`                                         | as sales documents (`Product/Service`\*, `Qty`, `Rate`, `Amount`) |
| Item categories   | `Category`/`Name`\*, `Description` (one row per category)                                                  |                                                                   |
| Tax rates         | `Tax rate name`/`Name`\*, `Code`, `Rate`/`Rate (%)`\*, `Description` (one row per rate)                    |                                                                   |

Grouping is slice 1's: rows sharing a number are one payment or credit; a row with neither number nor date continues
the one above. A payment with no number gets the key `date|name|account|ref no|total` (`DUPLICATE_KEY` if two in the
file share it, as for expenses); give a number to apply one payment to several invoices on flat files.

### Matching and rules (all money integer cents)

- **Payments received**: the invoice is found by its number and must belong to the payment's customer
  (`INVOICE_NOT_FOUND`, `INVOICE_CUSTOMER_MISMATCH`), be delivered (`INVOICE_NOT_DELIVERED`), appear once per payment
  (`DUPLICATE_APPLICATION`), and each amount must be > 0. **A payment never exceeds the open balance**: per invoice, the
  sum applied by every payment in the file must be ≤ the invoice's due amount (the engine's `dueAmount`: total after
  discount, adjustment and exclusive tax, less payments, write-offs and credits) plus what the linked payment already
  applies to it on a re-import (`PAYMENT_EXCEEDS_BALANCE`). The deposit account must be cash, bank or other current
  asset (the engine rule; `DEPOSIT_ACCOUNT_INVALID`). Unapplied amounts (a row with money but no invoice) are refused
  (`INVOICE_REQUIRED`), never posted as customer credit. Posting: Dr deposit account / Cr A/R.
- **Bill payments**: the bill is found by vendor + bill number (bill numbers repeat across vendors), must be open
  (`BILL_NOT_OPEN`), and the same balance rule applies against the bill's due amount. The payment account must be cash,
  bank or other current asset (engine rule; credit-card bill payments are refused, `PAYMENT_ACCOUNT_INVALID`).
  Posting: Dr A/P / Cr payment account.
- **Vendor credits**: vendor by name, item lines only (the item must be purchasable, `ITEM_NOT_PURCHASABLE`), same
  qty × rate and precision rules as sales documents. New A6 entity type `vendor_credit` (search and external ids; its
  links are removed when the credit is deleted). Posting: Dr A/P / Cr each item's cost (or inventory) account.
- **Item categories**: matched by name (case-insensitive; `Parent:Child` names are kept whole because engine
  categories are flat). Existing with the same description = match (no write); different description = edit.
- **Tax rates**: matched by code, else by name; the code defaults to the name. Rate is a percentage 0–100 with at
  most 4 decimals. An existing rate with a **different** percentage is refused (`TAX_RATE_DIFFERS`): changing a
  rate already used on documents is an edit for Settings, not an import. Same rate = match. The whole file is refused
  when sales tax is off (`SALES_TAX_FEATURE_NOT_ENABLED`, the engine's guard on its own tax-rate routes).

### Idempotency

Payments, bill payments and vendor credits: A6 external id `source` + type + key, upserted through the engine's
create/edit commands; re-committing edits the same records. Item categories and tax rates have no posting and a
natural unique key in the engine (name, code), so they match on it instead of an external id: re-importing is a no-op.
A payment without a number is keyed on its date, name, account, ref no and total, so re-importing it with a changed
amount (or any of those fields changed) creates a new payment, which the open-balance rule then checks like any other;
give payments a number to edit them on re-import. A blank category description keeps the existing description (the
row is a match and nothing is written); a different non-blank description edits it. Large list files are committed in
the same time-boxed batches as transactions.

### Defaults (conservative, like slice 1)

Payments received and bill payments post on import (the engine has no draft state for them); vendor credits are
**opened** (posted, like credit memos); imported tax rates are active; nothing is ever applied automatically
(vendor credits are not applied to bills, payments only to the invoices or bills named in the file). Slice 1's stay:
expense payee must be a vendor; receipts closed, credit memos open, estimates delivered.

### Slice-1 follow-ups

- **Journals without a number** are no longer refused. A dated row with no number starts a journal entry unless the
  entry above also has no number, has the same date and does not balance yet; then it is a further line of that entry.
  Rows with neither number nor date continue the entry above (report layout). So a flat file that repeats the date on
  every line splits into entries at each point where debits equal credits. Key: `je:<date>:<total cents>:<hash of the lines>`
  plus `#n` for the n-th identical entry in the file, so re-committing the same file matches the same journals. The
  engine refuses a journal without a number (`MANUAL_JOURNAL_NO_REQUIRED`, even with auto-numbering on), so the import
  supplies one on create: with journal auto-numbering on (Settings, the default) the engine's next journal number,
  which the engine then advances as it does for the journal form; with it off, or when that next number is already
  used, `IMP-` + the first 10 hex digits (upper case) of the SHA-1 of the key, so a re-import yields the same number.
  The dry run shows the `IMP-` number and refuses it (`DOCUMENT_NUMBER_EXISTS`) when a journal not imported from this
  source has it; an auto number is taken at commit, so the dry run shows none. Re-committing edits the linked journal
  without sending a number, so it keeps the one it got.
- **Large files**: a commit stops starting new transactions after ~20 seconds and returns `next_batch_start` (the
  index of the first transaction not processed; `null` when done). The client sends `batch_start` to continue; every
  request re-reads and re-validates the whole file (refusal is all-or-nothing, as before) and skips the transactions
  before `batch_start`. The web wizard loops until done. Safe to stop and resume because posting is idempotent.
- **Sales tax, discounts, classes**: `Tax code`/`Tax rate` on a sales or vendor-credit line resolves to an active
  tax rate by code, then name (`TAX_RATE_NOT_FOUND`), and is imported as the line's tax rate (amounts are tax
  exclusive) when sales tax is on; with sales tax off, or for other tax columns (`Tax amount`, `Taxable`), the row
  gets a warning that its tax was not imported. `Class` and `Location` resolve to the options of the tracking category
  of that name (`CLASS_NOT_FOUND` / `LOCATION_NOT_FOUND` when the option is missing) and are imported on journal,
  expense, sales and vendor-credit lines; when the company has no such category, or it is not enabled for that type,
  the row is warned "not imported". `Discount` columns are transaction-level in QuickBooks and the engine discounts
  only lines, so they are warned "not imported" on every row that has one; the totals then differ, so the warning
  says so.

### Refusals added

`INVOICE_NOT_FOUND`, `INVOICE_CUSTOMER_MISMATCH`, `INVOICE_NOT_DELIVERED`, `BILL_NOT_FOUND`, `BILL_NOT_OPEN`,
`DUPLICATE_APPLICATION`, `PAYMENT_EXCEEDS_BALANCE`, `INVOICE_REQUIRED`, `BILL_REQUIRED`, `DEPOSIT_ACCOUNT_INVALID`,
`PAYMENT_ACCOUNT_INVALID`, `VENDOR_NOT_FOUND`, `ITEM_NOT_PURCHASABLE`, `TAX_RATE_NOT_FOUND`, `TAX_RATE_DIFFERS`,
`RATE_INVALID`, `NAME_REQUIRED`, `CLASS_NOT_FOUND`, `LOCATION_NOT_FOUND`, `SALES_TAX_FEATURE_NOT_ENABLED`.

### Worked example (invariant fixture, slice 2)

Invoice S2-INV-1 100.00 to a customer (Dr A/R 100 / Cr Sales 100), bill S2-BILL-1 60.00 (Dr Expense 60 / Cr A/P 60).
Payment S2-PAY-1 applies 70.00: Dr Checking 70 / Cr A/R 70 (invoice due 30.00). A second file applying 40.00 more is
refused (`PAYMENT_EXCEEDS_BALANCE`, 40.00 > 30.00). Bill payment S2-BP-1 60.00: Dr A/P 60 / Cr Checking 60 (bill paid).
Vendor credit S2-VC-1 1 × 12.00: Dr A/P 12 / Cr the item's cost account 12. Each set balances, re-committing creates
nothing, the trial balance balances.

### Tests (slice 2)

Jest planner: payment grouping, invoice/bill resolution, open-balance rule across two payments in one file and with
the re-import allowance, deposit/payment account types, vendor credit items, journal blank-number grouping and keys,
tax/class/discount handling, categories and tax rates matching. Service: batch budget and `next_batch_start`,
commit through mocked engine services. Web vitest: new steps, batched commit loop. Invariants: `# ---- Ops M8 G38
slice 2 ----` section. Upstream files touched: none (the new entity type and subscriber are Evenbooks modules).

## Slice 3: unapplied payments, credits applied in the file, transaction discounts, slice-2 follow-ups

Same routes, resources and response shapes. Nothing new in the engine: each case below uses a representation the
engine (or an Evenbooks module) already has, or is refused per row.

### Unapplied payments (payments received, bill payments)

- New optional transaction column `Total amount` (`Payment total`, `Total payment`, `Amount received` for payments
  received; `Amount paid` for bill payments). The invoice/bill column is no longer required.
- A payment's total = its applied lines + its lines with an amount but no invoice/bill + (when `Total amount` is
  given) the excess of `Total amount` over those lines. `Total amount` below the sum of the lines is refused
  (`PAYMENT_TOTAL_TOO_SMALL`); a total of zero is refused (`TOTAL_NOT_POSITIVE`).
- Engine representation: the payment's `amount` is the total and its entries are only the applied lines, which the
  engine accepts on both forms. Payment received: Dr deposit account (total) / Cr A/R (total, customer), so the
  unapplied part is customer credit (A5 lists it and applies it later through the payment's edit path). Bill
  payment: Dr A/P (total, vendor) / Cr payment account (total), so the unapplied part is a debit balance on the
  vendor (a prepayment); it is applied later by editing the bill payment to add the bill. Contact balances come
  from the A/R and A/P ledger, so both show on the contact. Every payment with an unapplied amount gets a warning
  that says how much is kept as credit, so a file whose invoice column was not recognised can't post credit unnoticed.
  On the cash basis the engine posts only the applied part of a payment (see KNOWN_ISSUES), for bill payments too.
- Re-import guard: a linked payment that Evenbooks has since applied to an invoice/bill not named in the file is
  refused (`PAYMENT_APPLIED_SINCE_IMPORT`): re-importing it would undo that application.
- The open-balance rule of slice 2 is unchanged for the applied lines.

### Credits applied in the file (credit memos, vendor credits)

- New optional line columns: `Apply to invoice`/`Invoice no` (credit memos) or `Apply to bill`/`Bill no` (vendor
  credits), with `Amount applied`. A row may carry an item line, an application, or both; a row with only an
  application is never taken for a subtotal row.
- The invoice must be the customer's and delivered; the bill the vendor's and open (`INVOICE_NOT_FOUND`,
  `INVOICE_CUSTOMER_MISMATCH`, `INVOICE_NOT_DELIVERED`, `BILL_NOT_FOUND`, `BILL_NOT_OPEN`), once per credit
  (`DUPLICATE_APPLICATION`), amount > 0.
- Never over-applied: the applications of a credit must fit in its total after discount (`CREDIT_EXCEEDS_TOTAL`;
  line tax is not counted, so a taxed credit can apply at most its pre-tax total), and per invoice/bill the sum
  applied by every credit in the file must fit in its due amount (`CREDIT_EXCEEDS_BALANCE`).
- Posting: the credit is created/edited as in slice 2, then each application runs through the engine's own apply
  command (`CreditNoteApplyToInvoices`, `ApplyVendorCreditToBillsService`), one invoice or bill per call (the vendor
  service compares each bill's due with the summed amount). Applying moves no money: no journal lines. What the file
  does not apply stays open on the credit.
- Re-import: an application already there with the same amount is left alone; a new one is applied; a different
  amount on an invoice/bill the credit already applies to is refused (`CREDIT_APPLICATION_CHANGED`; change it in the
  app). Applications made in the app to documents the file does not name are kept.
- An application that fails after its credit was posted is reported on the row (`CREDIT_APPLY_FAILED`); the credit
  stays posted and linked, and a re-import applies what is missing.

### Transaction discounts (estimates, sales receipts, credit memos)

- The `Discount` column (`Discount amount`, `Discount %`, `Discount percent`, `Discount rate`, `Discount value`) is a
  transaction field: lines may repeat it, a different value is `HEADER_CONFLICT`. It is a percentage when the value
  ends with `%` or the header says `%`, percent or rate; otherwise an amount.
- Mapped to the engine's document discount (`discount`, `discountType`), always sent as an **amount** in cents: the
  engine computes a percentage discount in floating point, which can leave fractions of a cent in the journal. A
  percentage is converted with integer arithmetic (half up to the cent; a warning shows the amount when rounding was
  needed). Posting: receipts Dr deposit (net) + Dr Discount (discount) / Cr income (lines); credit memos Dr income
  (lines) / Cr A/R (net) + Cr Discount (discount); both balance.
- Refused: not a number, negative, more than 2 decimals (amount) or 4 (percent), over 100% (`DISCOUNT_INVALID`); more
  than the subtotal (`DISCOUNT_EXCEEDS_SUBTOTAL`); a discount on a document with a line tax code
  (`DISCOUNT_WITH_TAX`), because the engine taxes the amount before the discount (KNOWN_ISSUES).
- Vendor credits keep the slice-2 warning (out of scope). Invoices are imported by M1 as their open balance, which
  already has any discount taken off.

### Slice-2 follow-ups

- (a) The `IMP-` fallback number is checked against existing journals at commit; when taken the row fails with
  `DOCUMENT_NUMBER_EXISTS` instead of reaching the engine.
- (b) The dry run reserves auto-numbers: the index carries the engine's next journal number, and the planner walks
  the file in commit order, giving each new journal without a number the next number (or its `IMP-` number when the
  next one is taken) and advancing for every new journal, as the engine does. A later explicit `Num` equal to a
  reserved number is refused (`DOCUMENT_NUMBER_EXISTS`); the preview shows the predicted number.
- (c) The open-balance check no longer counts what a linked payment applies today as freed when that payment is
  itself refused by the balance check: the check repeats without the refused payments' allowance until stable.
- (d) A misplaced doc comment in `QboListImport.service.ts` moved to its method.
- Out of scope (KNOWN_ISSUES, Ops): two imports racing for the same journal number (the engine form has the same
  race) and foreign-currency payments.

### Refusals added (slice 3)

`PAYMENT_TOTAL_TOO_SMALL`, `PAYMENT_APPLIED_SINCE_IMPORT`, `CREDIT_EXCEEDS_TOTAL`, `CREDIT_EXCEEDS_BALANCE`,
`CREDIT_APPLICATION_CHANGED`, `CREDIT_APPLY_FAILED` (commit), `DISCOUNT_INVALID`, `DISCOUNT_EXCEEDS_SUBTOTAL`,
`DISCOUNT_WITH_TAX`. On payments an amount without a document is now unapplied; `INVOICE_REQUIRED` and
`BILL_REQUIRED` remain only for a credit's applied amount that names no invoice or bill.

### Worked example (invariant fixture, slice 3)

Invoice S3-INV-1 100.00 and S3-INV-2 50.00 (customer A), bill S3-BILL-1 80.00 (vendor B). Payment S3-PAY-1 total
130.00 applying 100.00 to S3-INV-1: Dr Checking 130 / Cr A/R 130; customer credit 30.00. Credit memo S3-CM-1
1 × 40.00, discount 10% (4.00), applies 20.00 to S3-INV-2: Dr Sales 40 / Cr A/R 36 / Cr Discount 4; S3-INV-2 due
30.00, credit left 16.00. Sales receipt S3-SR-1 2 × 25.00, discount 5.00: Dr Checking 45 + Dr Discount 5 / Cr Sales 50. Bill payment S3-BP-1 total 100.00 applying 80.00 to S3-BILL-1: Dr A/P 100 / Cr Checking 100; vendor balance
-20.00. Vendor credit S3-VC-1 1 × 12.00 applied 12.00 to a second bill. Each set balances; re-committing creates and
applies nothing; the trial balance balances.

### Tests (slice 3)

Jest planner (`QboTxnPlanner.slice3.spec.ts`): unapplied lines and totals, the re-import guard, credit
applications (ownership, over-application per credit and per document across the file, re-import), discounts
(amount, percent exact and rounded, refusals), auto-number reservation and the `IMP-` check, the stable open-balance
check. Service spec: engine bodies (amount vs entries, discount fields), applications after upsert, `IMP-` taken at
commit. e2e `test/ob-migration-slice3.e2e-spec.ts`. Invariants: `# ---- Ops M8 G38 slice 3 ----`. Upstream files
touched: none.

## Slice 4: foreign-currency payments, vendor credit discounts, slice-3 follow-ups (closes G38)

Same routes, resources and response shapes. No engine or `ob/Fx/` edits (not even its `exports`): the import reuses
the FX module's own `FxRequestCheckService` (the check behind the public payment routes) and `ExchangeRateResolver`
(the service behind `GET ob/fx/rates/resolve`), resolved with `ModuleRef` `strict: false` like the engine services,
so the rules can't drift from the public routes (decision 2026-12-15: reuse, never copy). The payment GL writers are
not touched; they post the home amounts and the realized gain or loss from the rate the import sends.

### Why the import must check currency itself

The import calls the engine's payment commands in-process, so the FX request check that guards the public routes
(rate default, `CURRENCY_MISMATCH`) does not run, and the engine DTO defaults a missing rate to 1. Today a payment for
a foreign-currency customer would post its foreign amount as home money. Slice 4 runs every valid payment's engine
body through `FxRequestCheckService.apply` with the payment route's rule (`DOCUMENT_ROUTES`, `id` on a re-import, so
an edit keeps its stored rate) during planning, so the dry run and the commit see the same refusals and rate, and the
commit always sends that explicit `exchangeRate`, so the rate-1 default never applies. The planner adds only what the
public route has no field for: the `Currency` column check, the home-payment rate warning, and refusing a rate of 0
(which the FX check would read as "no rate" and default).

### Foreign-currency payments received and bill payments

- New transaction columns: `Currency` (`Currency code`) and `Exchange rate` (`Exchange rate`, `FX rate`, `Currency
rate`). Transaction fields: lines may repeat them; a different value is `HEADER_CONFLICT`.
- The payment's currency is its contact's currency. Amounts in the file (lines, `Total amount`) are in that currency.
  A home-amount column (`Home amount`, `Amount (home)`) is not read; a row that has one gets a warning.
- Refusals, with the engine's codes and detail fields (`RowError` gets an optional `details`):
  - `Currency` given and not the contact's: `CURRENCY_MISMATCH` `{field: 'currency_code', currency_code, allowed:
[contact currency]}`.
  - An invoice/bill not in the contact's currency: `CURRENCY_MISMATCH` `{field: 'entries', currency_code, allowed}`.
  - Deposit/payment account neither home nor the contact's currency: `CURRENCY_MISMATCH` `{field:
'deposit_account_id' | 'payment_account_id', currency_code, allowed: [home, contact]}`.
  - `Exchange rate` not > 0 (planner), more than 9 decimals or ≥ 10^10 (the FX check): `INVALID_EXCHANGE_RATE`.
  - Foreign, no rate in the file, no stored rate on or before the payment date: `EXCHANGE_RATE_REQUIRED` (the
    resolver's own error, reported on the row).
- Rate used (the public route's order): the file's rate; else, on a re-import whose contact and date are unchanged,
  the linked payment's stored rate (so re-committing is a no-op even if newer rates were stored); else the resolver's
  rate for the payment date. A home-currency payment always gets 1; a rate other than 1 in the file is ignored with a
  warning (decision 2026-12-15). The rate means home units per 1 foreign unit (1 EUR = 1.10 home → `1.10`), as in the app.
- The open-balance, unapplied and applied-since-import rules are unchanged: due amounts and payment amounts are both
  in the document currency, so the comparisons stay in integer cents of one currency.
- The Exchange Gain or Loss account (upstream slug `exchange-grain-loss`) must exist for any foreign payment (the GL
  writer's rule); otherwise the row is refused in the dry run with the engine's `EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING` instead of failing at
  commit.
- Index additions: the home currency and each contact's and account's `currencyCode` (documents' currencies and the
  stored rates are read by the FX check itself).
- Other types (journals, estimates, sales receipts, credit memos, vendor credits) whose contact or account is in a
  foreign currency, or with a non-home `Currency`, are refused (`CURRENCY_NOT_SUPPORTED`, M1's code): the import
  would otherwise post them at rate 1. Foreign documents and credits stay a follow-up (KNOWN_ISSUES). **Expenses are
  left out entirely** (decision 2026-12-15): the expense import gets its own foreign-currency guard in #148.
- Preview data per payment: `currencyCode`, `exchangeRate`, `rateSource` (`file` | `resolved` with its `rateDate` |
  `kept` (a re-import keeping its stored rate) | `home`), and `homeTotalCents` = `homeCents(total, rate)` (indicative;
  the invoice/bill side is converted by the GL writers, whose rounding can differ by 1 cent at edge rates).
- Known limit: the open-balance check runs before the FX check, so a payment refused only by the FX check still
  counts against the invoice's open balance for later rows of the same file (conservative: it can refuse, never
  over-apply).

Worked example (invariant fixture): home USD, EUR rates 1.10 on 2030-01-01 and 1.00 on 2030-02-01. EUR invoice
S4-INV-1 100.00 dated 2030-01-10 (home 110.00); EUR bill S4-BILL-1 50.00 dated 2030-01-10 (home 55.00).

- Payment S4-PAY-1, 2030-01-20, 100.00 EUR, `Exchange rate` 1.20 in the file: Dr Checking 120.00 / Cr A/R 110.00 /
  Cr Exchange gain or loss 10.00.
- Bill payment S4-BP-1, 2030-02-15, 50.00 EUR, no rate (resolves 1.00): Dr A/P 55.00 / Cr Checking 50.00 /
  Cr Exchange gain or loss 5.00.
- Refused in the same company: a `Currency` of GBP on the EUR customer (`CURRENCY_MISMATCH`), a payment dated
  2029-12-31 without a rate (`EXCHANGE_RATE_REQUIRED`), rate `abc` (`INVALID_EXCHANGE_RATE`), a credit memo for the EUR
  customer (`CURRENCY_NOT_SUPPORTED`).

Rates and amounts are chosen so every product is exact; tests at rounding-edge rates assert only that each set
balances in home currency and that the foreign due amounts are right, never exact home cents.

### Vendor credit discounts

Vendor credits read the same transaction `Discount` columns as credit memos, with the same parsing, refusals
(`DISCOUNT_INVALID`, `DISCOUNT_EXCEEDS_SUBTOTAL`, `DISCOUNT_WITH_TAX`) and exact-amount mapping (`discount`,
`discountType: 'amount'`). The slice-2 "not imported" warning goes. Posting (engine): Dr A/P (net) + Dr the purchase
discount account (discount) / Cr each item's cost or inventory account (lines). Example: S4-VC-1 1 × 50.00, discount
5.00: Dr A/P 45 + Dr Purchase discount 5 / Cr Cost 50. Applications fit in the total after discount (slice 3 rule).

### Slice-3 follow-ups

- (a) `CREDIT_APPLY_FAILED` says how far it got: the result row carries `details: {applied, total, failed_row}` and
  the message names the applied rows ("applied 1 of 3 (row 5); row 7: ..."). A row whose credit posted but whose
  applications failed counts in `created`/`updated` and in a new `apply_failed` count, no longer in `failed` (which
  stays "not posted"), so the counts add up to the rows processed.
- (b) Percentage discounts keep the slice-3 rounding (half up to the cent, integer arithmetic) and its warning. The
  document stores an amount, so the app shows the discount as an amount, not a percentage: the warning says so, and
  the design keeps it deliberate (the engine's percentage path rounds in floating point).
- (c) A bare number under a plain `Discount` header stays an amount (QuickBooks exports the discount amount there;
  decision 2026-12-15).
  Because the header gives no unit, the transaction gets a warning "read as an amount; write `10%` or name the column `Discount %` for a percentage", once per
  transaction. Headers with `%`, percent or rate are unchanged.
- (d) The dry run counts refunds on re-imported credits: the index carries each linked credit's `refundedAmount`, and
  `CREDIT_EXCEEDS_TOTAL` compares refunds + applications elsewhere + the file's applications with the total after
  discount (the engine's `creditsRemaining`). The message names the refunded amount.
- (e) `checkAppliedSinceImport` runs only on payments without errors: an unresolved invoice/bill made its line look
  unnamed and added a second, misleading error.

### Web

- Payment field lists gain `Currency` and `Exchange rate`; vendor credits gain `Discount`.
- Payment preview columns: Currency, Exchange rate (with "from file / stored / rate of <date>"), Home total
  (indicative), after Unapplied. Columns stay hidden when every payment is home currency.
- Summary step: a row with `CREDIT_APPLY_FAILED` shows "applied k of n" and the new `apply_failed` count.
- `messages.ts`: `CURRENCY_MISMATCH`, `EXCHANGE_RATE_REQUIRED`, `INVALID_EXCHANGE_RATE`, `CURRENCY_NOT_SUPPORTED`,
  `EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING`.
- `e2e/import.spec.ts`: new test on a fresh company (multi-currency on, EUR rate and EUR customer/invoice made through
  the public API): upload a foreign payment file, the preview shows currency, rate source and home total; a GBP row is
  refused; import with skip; the invoice is paid in EUR.

### Refusals added (slice 4)

`CURRENCY_MISMATCH`, `EXCHANGE_RATE_REQUIRED`, `INVALID_EXCHANGE_RATE`, `EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING`;
`CURRENCY_NOT_SUPPORTED` now also on transaction types.

### Tests (slice 4)

Jest planner (`QboTxnPlanner.slice4.spec.ts`): currency/rate columns and header conflicts, each `CURRENCY_MISMATCH`
case, rate validation, rate order (file, stored on re-import, resolved, home = 1), `EXCHANGE_RATE_REQUIRED`,
gain/loss account check, `CURRENCY_NOT_SUPPORTED` on other types, vendor credit discounts, follow-ups (a)-(e).
Service spec: payment bodies carry `exchangeRate` (never omitted), rate resolution with a mocked resolver, partial
application reporting and counts. Server e2e `test/ob-migration-slice4.e2e-spec.ts` (fixed dates ≤ 2035, asserts only
its own contacts and documents). Web vitest for preview columns and messages; Playwright as above. Invariants:
`# ---- Ops M8 G38 slice 4 ----` (the worked examples: each imported FX payment's journal balances in home currency, the
gain/loss lines post to Exchange Gain or Loss with the expected sign, foreign due amounts are zero, re-commit is a
no-op, refusals as listed, vendor credit discount entry, trial balance balances).

### Closing G38

After slice 4, ROADMAP G38 and M1 Importer are marked done. What stays open goes to KNOWN_ISSUES (Ops): foreign
journals, expenses, sales documents and credits; home-amount columns; the journal auto-number race; background jobs
for very large files.

### Upstream files touched

None, and nothing under `ob/Fx/` (no `exports` change was needed: `ModuleRef` `strict: false` finds the FX services).

### Decisions (2026-12-15)

1. Reuse the FX module's check and rate services; never copy their rules.
2. Foreign rows on other types are refused (`CURRENCY_NOT_SUPPORTED`), except expenses (guarded by #148).
3. A rate on a home-currency payment is ignored with a warning.
4. A bare number under "Discount" is an amount, with a warning.
5. M1 Importer is ticked; the projects mapping and the tie-out link stay in KNOWN_ISSUES.
