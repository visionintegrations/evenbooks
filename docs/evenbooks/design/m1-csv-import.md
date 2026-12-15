# M1 (CSV fallback) + M2: QuickBooks Online CSV import and opening-balance wizard

Roadmap Milestone 6, rows M1 (CSV fallback only) and M2. Gap rows M1, M2 in `GAP_ANALYSIS.md`.
Code: `packages/server/src/modules/ob/Migration/`.

## Problem

A QuickBooks Online user must be able to move without an Intuit developer app or OAuth credentials. QuickBooks Online
lets any user export lists and reports to CSV/Excel. The engine has a generic import (`modules/Import/`), but it does
not know QuickBooks column names or account/detail types, cannot express sub-customers or terms, is not idempotent,
and has no open-item or opening-balance path that avoids double counting A/R and A/P.

## How QuickBooks Online behaves (`UX_PARITY_SPEC.md`)

- Gear → Import data (§ "Bulk import": customers, vendors, accounts, products, invoices) with field mapping, and
  every list/report has an Export to Excel/CSV.
- Account form (§4.4): Account type, Detail type, sub-account (`Parent:Child` full names in exports), opening
  balance + as-of date that posts to **Opening Balance Equity** (§8, equity detail types).
- Customers (§3.1): sub-customers are shown as `Parent:Child`; Terms (Net 30, ...) per customer.
- Starting fresh on a date: open invoices and unpaid bills are re-entered (they carry A/R and A/P), every other
  balance-sheet account gets its balance as of the date, and the difference lands in Opening Balance Equity.

## Why not the engine Import module as is

The engine import is a stateful upload → map → preview → process flow over files on disk, one engine resource per
upload, no external ids and no invoice/bill open-item semantics. We reuse its sheet parsing (`xlsx`, the same
library and options as `Import/sheet_utils.ts`) and the engine application services it calls, and add a QuickBooks
layer: header aliasing (including the title rows and group/total rows of QuickBooks report exports), type mapping,
reference resolution by `Parent:Child` names, per-row errors, and idempotent commits through A6 external ids.

## API (module `ob/Migration`, all under `/api/ob/migration`)

| Method | Path                        | Body                                                                                | Permission (engine subject)                                                  |
| ------ | --------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| POST   | `/qbo/:resource/dry-run`    | multipart `file` (+ `source`, `conversion_date`), or JSON below                     | View                                                                         |
| POST   | `/qbo/:resource/commit`     | same, plus `skip_invalid`                                                           | Create and Edit (invoices and bills also need ManualJournal Create and Edit) |
| POST   | `/opening-balances/dry-run` | `{ conversion_date, lines: [{account_id \| account_name, debit, credit}], force? }` | ManualJournal Create and Edit                                                |
| POST   | `/opening-balances`         | same                                                                                | ManualJournal Create and Edit                                                |

- `:resource` ∈ `accounts, customers, vendors, items, invoices, bills` (import in that order).
- JSON body alternative: `{ content: "<csv text or base64 xlsx>", encoding?: "utf8" | "base64", source?, conversion_date?, skip_invalid? }`.
- `source` (default `qbo-csv`) is the A6 external-id source. It must be `qbo` or start with `qbo-`, at most 100 characters
  (else 400 `IMPORT_SOURCE_INVALID`), and is lowercased (`QBO-csv` and `qbo-csv` are one namespace), so a migration cannot match or update records linked by another integration. Natural keys: account and customer full name
  (`Parent:Child`), vendor and item name, invoice number, bill `vendor|number|date`.
- Dry run response: `{ resource, source, total_rows, valid_rows, error_rows, rows: [{ row, key, action, errors[], warnings[], data }] }`,
  `action` ∈ `create | update | match` (`match` = an unlinked record with the same name exists and will be linked).
- Commit validates all rows first. With any error and no `skip_invalid`, it answers `400 IMPORT_VALIDATION_FAILED`
  with the dry-run rows and writes nothing. Then each valid row is upserted (A6 `ExternalIdsService.upsert`) in file
  order (parents before children), returning `{ ..., created, updated, matched, failed, rows: [{ row, key, id, action, error? }] }`.
  Re-running the same file edits the same records: no duplicates.

### Column mapping (case/punctuation-insensitive aliases, first match wins)

- **Accounts** (Account List report / account import): `Account | Full name | Name`, `Type | Account type`,
  `Detail type`, `Description`, `Account # | Number | Code`. `Balance` is ignored (M2 posts balances).
  Type → A3 group → engine type (Bank → bank, or cash for the cash-on-hand detail type; Other Current Assets →
  other-current-asset, or inventory; ...). Detail type is matched to the A3 catalogue by label; an unknown one is a
  warning and gets the type default. Matching: same full name, or for A/R, A/P, Opening Balance Equity, Retained
  Earnings and Undeposited Funds the engine's predefined account of that kind. Matched accounts are only linked.
- **Customers** (Customer Contact List / import template): `Customer | Name | Display name | Customer full name`,
  `Company | Company name`, `Email`, `Phone | Phone numbers`, `Mobile`, `Website`, `Billing address | Street`, `City`,
  `State`, `ZIP | Postal code`, `Country`, `Terms`, `Notes`, `Currency`, `Opening balance`. `Parent:Child` makes a
  sub-customer of an existing or earlier-row parent (A4 profile, up to four levels); the display name is the leaf.
  `Terms` resolves an A4 term by name; `Net N` / `Due on receipt` is created when missing; anything else is an error.
  A non-zero opening balance is a warning and is not imported (open invoices carry A/R).
- **Vendors**: as customers without sub-customers; vendor terms are a warning (A4 has customer terms only).
- **Items** (Product/Service List): `Product/Service name | Product/Service | Name | Item name`, `Type`
  (Service, Non-inventory, Inventory), `Sales description | Description`, `SKU`, `Sales price / rate | Price`,
  `Income account`, `Purchase description`, `Purchase cost | Cost`, `Expense account`, `Inventory asset account`.
  Accounts are resolved by full name. Quantity on hand is not imported (warning).
- **Invoices** (Open Invoices report): `Num | No. | Invoice no`, `Customer | Name`, `Date | Invoice date`,
  `Due date`, `Terms`, `Amount`, `Open balance`, `Memo`. **Bills** (Unpaid Bills report): `Num`, `Vendor | Name`,
  `Date`, `Due date`, `Amount`, `Open balance`, `Memo`. Rows whose transaction type is not Invoice/Bill (credit
  memos, payments, vendor credits) are errors (`UNSUPPORTED_TRANSACTION_TYPE`). Grouped report layouts (customer
  header rows, `Total for ...` rows, the `TOTAL` row and the footer) are understood.

Money: `$1,234.56`, `-12.00`, `(12.00)`; rounded to cents. Dates: `MM/DD/YYYY`, `M/D/YY`, `YYYY-MM-DD`, Excel serials.
Only the base currency is supported (`CURRENCY_NOT_SUPPORTED`).

## Accounting entries

An open invoice becomes one engine invoice (delivered) with a single description line for its **open balance**,
crediting Opening Balance Equity: Dr A/R (customer) / Cr OBE. An unpaid bill: Dr OBE / Cr A/P (vendor). Income and
expense are untouched, so pre-conversion revenue is not counted twice. This needs the engine to accept the Opening
Balance Equity account on a description-only invoice/bill line (QuickBooks allows any account there); that is the
one upstream behaviour change, limited to the account with slug `opening-balance-equity` **and** to calls made inside
the migration import (an AsyncLocalStorage flag, `OpeningBalanceLines.context.ts`). Normal API invoices and bills
still reject it.

Upload limits: 10 MB per file, 100 MB uncompressed for Excel (every zip entry is inflated with a running output cap before parsing; declared sizes are not trusted), 50,000
rows and 200 columns (`IMPORT_FILE_TOO_LARGE`, 400, with `payload.limit` = `bytes` / `uncompressed` / `rows` /
`columns`). CSV uploads go through `readBoundedCsvSheet` (`ob/common/boundedSheet.ts`): the format is never sniffed
(a `.csv` that is really SYLK/HTML/RTF/DIF is `IMPORT_FILE_INVALID`) and rows/columns are capped before cells are built.

M2 posts one manual journal dated `conversion_date` (`journal_number` `OPENING-BALANCE`, upserted by external id
`opening-balance`, so re-posting edits it). Lines are the balance-sheet accounts given, except A/R and A/P (their
balances already come from the open items), plus one Opening Balance Equity line for the difference.

- A/R or A/P lines are compared with the ledger balance of that account as of the conversion date
  (`AR_AP_MISMATCH` unless `force`), then left out.
- If the lines include Opening Balance Equity the input is a full trial balance: it must balance
  (`OPENING_BALANCES_UNBALANCED`). Otherwise OBE takes the difference.
- Income/expense accounts are rejected (`ACCOUNT_NOT_BALANCE_SHEET`); a line with both debit and credit, or a
  repeated account, is rejected.
- If any ledger transaction other than the imported open items (same `source`) and the opening journal itself is
  dated on or before the conversion date, posting is refused (`CONVERSION_DATE_AFTER_TRANSACTIONS`, 409) unless
  `force: true`.

Worked example (used by the invariants): open invoices 1,200.00 + 300.00 (A/R 1,500.00), unpaid bill 450.00.
Invoices: Dr A/R 1,500 / Cr OBE 1,500. Bill: Dr OBE 450 / Cr A/P 450. Opening lines: Checking Dr 10,000.00, Savings
Dr 2,500.00, Credit card Cr 800.00, Loan Cr 5,000.00, A/R Dr 1,500.00 (checked, skipped), A/P Cr 450.00 (checked,
skipped). Journal: Dr Checking 10,000, Dr Savings 2,500, Cr Credit card 800, Cr Loan 5,000, Cr OBE 6,700. Final OBE
credit balance = 6,700 + 1,500 − 450 = 7,750.00 = total assets 14,000.00 − liabilities 6,250.00. TB balances.

## Edge cases

- Duplicate keys within one file, a missing parent, a sub-customer deeper than four levels, an account name shorter
  than 3 characters or a code outside 3-6 characters (engine limits) are row errors.
- An invoice or bill number already used by an unlinked engine document is an error (never taken over).
- Open balance > amount, open balance ≤ 0, or a date after `conversion_date` (when given) are errors.
- Re-committing an invoice after it was paid in Evenbooks goes through the engine edit, which keeps its rules.
- The upsert gate and claim protocol from A6 apply, so concurrent commits of one file cannot duplicate rows.

## Test plan

- Jest: header detection and aliasing, report group/total rows, money/date parsing, account type/detail mapping,
  name splitting and depth, terms parsing, row validators per resource, dry-run planning (create/update/match),
  commit refusing invalid files, opening-balance builder (plug, TB mode, A/R/A/P skip and mismatch, rejections),
  conversion-date conflict.
- Invariants (`# --- M1/M2 ---`): a fresh company imports the fixture CSVs in `scripts/evenbooks/fixtures/qbo/`
  (dry run first, then commit, then commit again); counts are unchanged by the second commit; A/R equals the open
  invoices; A/P equals the unpaid bills; the opening balance refuses an earlier-dated transaction without `force`;
  OBE equals the expected 7,750.00; the TB and balance sheet balance.

## Upstream files touched

- `App/App.module.ts`: register `ObMigrationModule`.
- `Accounts/Accounts.module.ts`, `Bills/Bills.module.ts`, `ManualJournals/ManualJournals.module.ts`: export the
  application service.
- `Items/ItemsEntries.service.ts`: `validateEntriesItemOrAccount` also accepts the Opening Balance Equity account.

## Known gaps

- History import, classes/locations/tax codes/attachments (rest of M1). The QuickBooks Online API importer (OAuth) is
  dropped (2026-12-14); file import is the supported migration path.
- Credit memos, unapplied payments and vendor credits in the open-item reports; multi-currency.
- Mid-year conversions: year-to-date income and expense balances are not posted (balance-sheet accounts only).
- Inventory quantities on hand (use an inventory adjustment); vendor terms; item categories.
- Excel (xlsx/xls) uploads are bounded by the 10 MB / 100 MB inflate caps, `sheetRows` and the post-parse range check,
  not by a pre-parse cell cap like CSV.
