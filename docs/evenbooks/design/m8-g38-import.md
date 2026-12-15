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
