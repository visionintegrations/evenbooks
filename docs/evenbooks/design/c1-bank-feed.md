# C1 Bank feed and reconcile

Workstream C1 in `ROADMAP.md` (Milestone 5). Gap rows B1–B4 in `GAP_ANALYSIS.md`. UX: `UX_PARITY_SPEC.md` §5.1–5.3.

## Problem

The engine already has most of the plumbing: uncategorized bank lines (`uncategorized_cashflow_transactions`),
Plaid sync (off unless `BANK_FEED_ENABLED`), bank rules with recognition, matching to invoices/bills/expenses/
journals/cashflow, exclude, and a full reconciliation (draft → finish → undo, difference must be zero, reconciled
ledger rows locked). What is missing for QuickBooks parity:

1. **File import**: no OFX/QFX/QBO parser; the generic CSV import has no bank-statement mapping (single amount vs
   debit/credit columns, date format) and no de-duplication on re-import.
2. **Add / split / transfer**: "categorize" creates only one-account cashflow transactions; no payee, no
   Class/Location (A2), no split. Undo **hard-deletes** the cashflow transaction (breaks AGENTS rule 1).
3. **Match** cannot target A5 bank deposits.
4. **Rules**: no auto-add, no exclude action, no split by % / amount, no Class/Location, no "Test rule".
5. **Reconcile**: no service charge / interest step, no reconciliation report, finish/undo not audited.
6. **Live aggregator**: Plaid is hard-wired; no provider seam.
7. **Web**: the Banking screens in `packages/web` are sample-only mockups.

## How QuickBooks Online behaves (UX_PARITY_SPEC §5)

- §5.1 Bank transactions: account cards (Bank balance / In books / n to review), tabs **For review**,
  **Categorized**, **Excluded**; row expand with **Categorize** (payee, category, Class, Location, memo, **Split**),
  **Find match**, **Record as transfer**; batch **Accept** / **Exclude**; **Undo** on Categorized and Excluded.
  **Upload from file** (CSV, QFX, QBO, OFX). Excluded items never post.
- §5.2 Rules: Money in/out, account (or all), All/Any conditions on Description / Bank text / Amount, Then
  Assign (payee, category or split by % / amount, Class, Location, memo) or Exclude, **auto-post** (post matching lines without review).
- §5.3 Reconcile: account, statement ending date + ending balance, optional service charge / interest earned
  (each posts a transaction), tick cleared items, Difference must be 0.00 to finish, history + report, undo,
  warning when a reconciled transaction is edited.

## Decisions

- **Reuse, don't duplicate.** Imported lines are ordinary engine `uncategorized_cashflow_transactions`, created
  through the engine's `CreateUncategorizedTransactionService` (events and the per-account "to review" counter keep
  working). Exclude, match (engine types), recognition and reconciliation stay the engine's.
- **New module `modules/ob/BankFeed`** owns: parsers, provider seam, imports + de-dup, the bank-feed posting
  document (add / split / transfer / service charge / interest), BankDeposit match type, rule settings, the
  reconcile extensions and the read model for the three tabs.
- **Posting document instead of engine cashflow transactions.** Add/split/transfer create an Evenbooks document
  `ob_bank_feed_postings` + lines with its own GL reference type `BankFeedPosting` (A5 pattern). Undo **voids**:
  reversing GL rows (same date, note `Voided`, line index + 1000 so reconcile keys stay unique), document kept.
  The feed line is linked with `categorize_ref_type = 'BankFeedPosting'`, so the engine's reconcile marks it as a
  bank-feed (cleared) item and the engine's `DELETE /banking/categorize/:id` also works: an Evenbooks subscriber on
  `onTransactionUncategorizing` voids the posting in the same DB transaction.
  Trade-off: the result shows as "Bank feed" in registers, not as an engine Expense/Deposit document (gap, revisit
  after A1 gives engine documents a void).
- **Base currency only** (bank account currency = base currency), like A5.
- **Money**: integer milli-units in code (`DECIMAL(13,3)` columns, the GL scale). Parsed text amounts are converted
  by string parsing, never through float multiplication.
- **De-dup key** per bank account, unique in `ob_bank_feed_lines(account_id, dedupe_key)`:
  OFX/QFX/QBO `fitid:<FITID>`; CSV (or OFX without FITID) `h:<sha256(date|amount|description|n)>`, where `n` is the
  occurrence number of that same tuple inside the file (two identical coffees on one day both import; re-importing
  the same file imports nothing).
- **CSV parsing reuses the engine Import module's sheet reader** (`Import/sheet_utils.parseSheetData`, read-only
  use, no edits to `modules/Import*`), then applies the bank mapping. The generic Import flow (upload → map →
  commit) stays as is for other resources and for Team Ops' migration importer.
- **Upload API takes the file as text in JSON** (`content`, max 5 MB) so the same endpoint serves the web wizard,
  scripts and the invariants script without multipart handling.
- **Provider seam**: `BankFeedProvider` interface (`id`, `label`, `kind: file | aggregator`, `isEnabled()`,
  `parse(file)` for file providers, `sync(accountId)` for aggregators). Registered: `file` (OFX/QFX/QBO/CSV) and
  `plaid` (adapter that reports the engine's Plaid integration, enabled only with `BANK_FEED_ENABLED` and keys).
  No service sign-up: a real aggregator account is a **needs-a-human** item.
- **Rules**: engine rules keep conditions, priority and the single assigned account. Evenbooks settings live in
  `ob_bank_rule_settings` (1:1 with `bank_rules`): `action` (`assign` | `exclude`), `auto_add`, `payee_id`,
  `class_id`, `location_id`, `split_mode` (`none` | `percent` | `amount`) + `splits` JSON. A rule whose assigned
  account is a bank / cash / credit-card account records a **transfer**. After an import the engine recognition runs
  synchronously for the new lines; recognized lines whose rule has `auto_add` are posted (or excluded) at once and
  land in Categorized / Excluded with the rule name.
- **Reconcile**: the engine reconciliation is kept (it already stores reconciled status per bank ledger line in
  `bank_reconciliation_transactions` and blocks edits/deletes of reconciled rows with
  `BANK_RECONCILIATION_TRANSACTION_LOCKED`). "Cleared" (✓) = the ledger row is linked to an accepted feed line or
  ticked in the draft; "Reconciled" (R) = linked to a finished reconciliation. Evenbooks adds: service charge /
  interest earned postings (auto-ticked in the draft), a reconciliation report, history with the bank-feed view,
  a void guard (a posting whose bank row is reconciled cannot be undone until the reconciliation is undone), and
  audit-log rows for finish and undo.

## Data model (tenant migration `20261216120000_ob_bank_feed.ts`)

- `ob_bank_feed_imports`: `id`, `account_id`, `provider` (`file`), `format` (`ofx` | `csv`), `file_name`,
  `batch` (engine batch id written on the lines), `rows_total`, `rows_imported`, `rows_duplicate`,
  `statement_balance` DECIMAL(13,3) null, `statement_balance_date` null, `user_id`, `created_at`.
- `ob_bank_feed_lines`: `id`, `uncategorized_transaction_id` (unique), `account_id`, `import_id`, `dedupe_key`,
  `fitid` null, `check_number` null; unique (`account_id`, `dedupe_key`).
- `ob_bank_feed_postings`: `id`, `kind` (`expense` | `deposit` | `transfer` | `service_charge` | `interest_earned`),
  `bank_account_id`, `direction` (`in` | `out`), `date`, `amount` DECIMAL(13,3) > 0, `payee_id` null, `memo`,
  `reference_no`, `uncategorized_transaction_id` null, `rule_id` null, `reconciliation_id` null, `currency_code`,
  `user_id`, `voided_at`, `voided_by`, `void_reason`, timestamps.
- `ob_bank_feed_posting_lines`: `id`, `posting_id` (cascade), `index`, `account_id`, `amount` DECIMAL(13,3) ≠ 0,
  `description`, `class_id`, `location_id`.
- `ob_bank_rule_settings`: `id`, `bank_rule_id` (unique, cascade), fields above.

## API (all under `/api/ob`)

| Method | Path                                          | Notes                                                                            |
| ------ | --------------------------------------------- | -------------------------------------------------------------------------------- |
| GET    | `/bank-feed/providers`                        | provider seam status                                                             |
| GET    | `/bank-feed/accounts`                         | cards: books balance, last statement balance, to-review count, last import       |
| POST   | `/bank-feed/imports/preview`                  | `{account_id, content, file_name?, format?, csv?}` → columns, rows, duplicates   |
| POST   | `/bank-feed/imports`                          | same body → `{import_id, imported, duplicates, auto_added, auto_excluded}`       |
| GET    | `/bank-feed/imports?account_id=`              | import history                                                                   |
| GET    | `/bank-feed/transactions?account_id&status=`  | `review` \| `categorized` \| `excluded`, with suggestion / result                |
| GET    | `/bank-feed/transactions/:id/matches`         | engine candidates + A5 deposits                                                  |
| POST   | `/bank-feed/transactions/:id/add`             | `{payee_id?, memo?, account_id?, class_id?, location_id?, lines?[]}` (split)     |
| POST   | `/bank-feed/transactions/:id/transfer`        | `{account_id, memo?}`                                                            |
| POST   | `/bank-feed/transactions/:id/match`           | `{matches: [{reference_type, reference_id}]}` (engine matcher)                   |
| POST   | `/bank-feed/transactions/:id/undo`            | void posting / unmatch / un-exclude                                              |
| POST   | `/bank-feed/transactions/accept`              | `{ids}`: accept rule suggestions in bulk                                         |
| GET    | `/bank-feed/postings/:id`                     | posting with lines                                                               |
| GET    | `/bank-rules`, PUT `/bank-rules/:id/settings` | engine rules merged with settings                                                |
| POST   | `/bank-rules/test`                            | `{conditions, conditions_type, apply_if_account_id?, apply_if_transaction_type}` |
| POST   | `/reconciliations/:id/adjustments`            | `{date, service_charge?, service_charge_account_id?, interest_earned?, …}`       |
| GET    | `/reconciliations/:id/report`                 | summary + cleared / uncleared detail                                             |

CSV mapping (`csv`): `date_column`, `description_column`, `amount_mode` (`single` | `debit_credit`),
`amount_column` / `debit_column` + `credit_column`, `negate` (bank shows money out as positive), `date_format`
(`MM/DD/YYYY` | `DD/MM/YYYY` | `YYYY-MM-DD` | `MM/DD/YY` | `DD/MM/YY`), `payee_column?`, `reference_column?`,
`skip_rows?`.

Errors (400 unless noted): `BANK_FEED_ACCOUNT_INVALID`, `BANK_FEED_CURRENCY_UNSUPPORTED`, `BANK_FEED_FILE_EMPTY`,
`BANK_FEED_FILE_TOO_LARGE`, `BANK_FEED_FORMAT_UNKNOWN`, `BANK_FEED_OFX_INVALID`, `BANK_FEED_CSV_MAPPING_INVALID`,
`BANK_FEED_CSV_ROW_INVALID` (row number + reason), `BANK_FEED_LINE_NOT_FOUND` (404),
`BANK_FEED_LINE_NOT_IN_REVIEW`, `BANK_FEED_LINE_ACCOUNT_INVALID`, `BANK_FEED_SPLIT_TOTAL_MISMATCH`,
`BANK_FEED_SPLIT_LINE_INVALID`, `BANK_FEED_TRANSFER_ACCOUNT_INVALID`, `BANK_FEED_POSTING_RECONCILED`,
`BANK_FEED_RULE_SPLIT_INVALID`, `BANK_FEED_ADJUSTMENT_INVALID`, `BANK_FEED_NOTHING_TO_UNDO`, plus engine
`TRANSACTIONS_DATE_LOCKED` and A2 dimension errors.

## Accounting entries (base currency USD; Checking is the bank account)

1. Feed line −120.00 "OFFICE DEPOT" → **Add**, split Office supplies 80.00 (Class Events) + Meals 40.00:
   Dr Office supplies 80.00 (Events) · Dr Meals 40.00 / Cr Checking 120.00.
2. Feed line +500.00 → **Add** to Sales: Dr Checking 500.00 / Cr Sales 500.00.
3. Feed line −1,000.00 → **Transfer** to Savings: Dr Savings 1,000.00 / Cr Checking 1,000.00 (money in reverses).
4. Credit-card account feed, charge −45.00 to Fuel: Dr Fuel 45.00 / Cr Card 45.00 (same rule: money out credits
   the feed account).
5. Reconcile service charge 15.00: Dr Bank charges 15.00 / Cr Checking 15.00. Interest earned 2.50: Dr Checking
   2.50 / Cr Interest income 2.50.
6. **Undo** of (1): reversing rows dated on the original date, note `Voided`: Dr Checking 120.00 / Cr Office
   supplies 80.00 · Cr Meals 40.00. Net effect zero, both sets kept.
7. Rule split 60 % / 40 % on −100.01: 60.01 / 40.00 (largest-remainder rounding in milli-units; the sum always
   equals the bank amount). Split by amount: fixed lines, one "remainder" line takes the rest (must stay ≠ 0 and
   the fixed lines may not exceed the bank amount, else the suggestion falls back to review).

Import, preview, exclude and match-suggestions post nothing.

## Edge cases

- Re-import of an overlapping statement: only unseen keys import; the response counts duplicates.
- Concurrent imports of the same file: the unique key makes the second transaction fail on the first duplicate and
  roll back entirely (reported as `BANK_FEED_IMPORT_CONFLICT`, retry imports nothing new).
- OFX SGML (v1, unclosed tags) and XML (v2); QFX/QBO are OFX with vendor tags. Amount sign from `TRNAMT`.
  Dates `YYYYMMDD[HHMMSS[.XXX]][TZ]` → date part. Multiple statements in one file: only the first bank/credit-card
  statement is used (warning).
- CSV amounts: `1,234.56`, `$1,234.56`, `(12.50)`, `-12.50`, `12.50-`, blank debit/credit cells. Invalid date or
  amount rejects the whole file with the row number (nothing half-imported).
- Undo of a posting whose bank row is in a finished reconciliation → `BANK_FEED_POSTING_RECONCILED` (warns; undo the
  reconciliation first). The engine already blocks deleting/editing reconciled rows of other documents.
- Undo of a match uses the engine's unmatch; a payment the engine created when matching an invoice/bill stays
  posted (it is a real payment; void it separately). Gap noted.
- Locked periods: postings and voids go through the engine's `TransactionsLockingGuard`.
- Deposits (A5) matched to a feed line are listed as candidates only while not voided and not already matched.

## Test plan

- Jest (pure): OFX SGML/XML/QFX parsing; CSV mapping (single / debit-credit, negate, date formats, amount forms,
  bad rows); de-dup keys incl. in-file duplicates; amount parsing; posting GL builder (add, split, transfer, card,
  service charge, interest, void reversal, balanced, index offsets); split validation; rule split allocation
  (% and amount); feed status classification; provider registry.
- Live (`accounting_invariants.py`, section `C1 bank feed & reconcile (Team Banking)`): import an OFX file → ledger
  unchanged and lines in For review; re-import → 0 new; CSV debit/credit import; add / split / transfer post
  balanced entries and move the bank by the line amount; exclude posts nothing; undo restores balances (originals +
  reversal kept); rule with auto-add posts on import; reconcile with service charge + interest finishes with
  difference 0 and reconciled balance = statement ending balance; undo of a reconciled posting is refused; trial
  balance balances.

## Upstream files touched

- `modules/App/App.module.ts`: register `ObBankFeedModule`.
- `modules/BankingMatching/BankingMatching.module.ts`: export `GetMatchedTransactions`, `MatchBankTransactions`,
  `UnmatchMatchedBankTransaction` (used by the ob read model and actions).
- `modules/BankingTransactions/constants.ts`: `TransactionTypes.BankFeedPosting`.
- `i18n/en/transaction_type.json`: label "Bank feed".
