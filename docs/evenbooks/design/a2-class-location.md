# A2 Class and Location dimensions

Workstream A2 [C5] in `ROADMAP.md`. Gap row C5 and risk 1 in `GAP_ANALYSIS.md`.

## Problem

The engine has tracking categories (unlimited dimensions with options), but only manual-journal lines accept them.
On every other document the global validation pipe silently drops `tracking_categories`, and no report can filter
or group by them. QuickBooks users rely on **Class** (per line) and **Location** (per transaction) for
"P&L by Class", "P&L by Location" and filtered reports.

## How QuickBooks Online behaves (UX_PARITY_SPEC §3 "Common header options", §3.1, §3.2)

- Settings → Advanced → Categories: **Track classes** (assign "one to each row in transaction" or "one to entire
  transaction") and **Track locations** (one per transaction; the label can be renamed to Business, Department,
  Division, Property, Store or Territory).
- Class appears as a line column (or a header field), Location as a header field, on invoices, receipts,
  credit memos, estimates, bills, vendor credits, expenses/checks, payments and deposits.
- Reports: "Profit and Loss by Class" / "by Location" show one column per class/location plus "Not specified" and
  Total. Most reports have a Class/Location filter.

## Design: extend tracking categories, no parallel system (GAP_ANALYSIS risk 1)

### Data model (tenant migration `20261214130000_ob_line_tracking_categories.ts`)

- `items_entries.tracking_categories` JSON, nullable. Covers invoices, estimates, receipts, credit notes, bills,
  vendor credits (and recurring invoices, which share the table).
- `expense_transaction_categories.tracking_categories` JSON, nullable.
- Stored shape: `[{ "categoryId": 1, "optionId": 4 }]`, one option per category per line. The JSON lives on the
  source line only; the ledger keeps using the existing relational `account_transaction_tracking_categories`.
- Settings group `ob_dimensions`: `track_classes`, `track_locations`, `class_category_id`, `location_category_id`,
  `class_assignment` (`per_line` | `per_transaction`), `location_label`.

### Settings and lists (module `modules/ob/Dimensions`)

| Method   | Path                                   | Notes                                                                                                                                                                                                                                                                         |
| -------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET/PUT  | `/ob/dimensions/settings`              | `{track_classes, track_locations, class_assignment, location_label}`. Turning one on enables the engine `tracking_categories` feature and creates (or reactivates) a system tracking category "Class" / "Location" with every module. Turning off deactivates it; data stays. |
| GET/POST | `/ob/classes`, `/ob/locations`         | List options of the system category / add one `{name}`. Options are ordinary tracking options, so their ids are what lines and filters use.                                                                                                                                   |
| GET      | `/ob/reports/profit-loss-by-dimension` | `?dimension=class\|location` (or `category_id`), `from_date`, `to_date`, `basis`. Columns = each option + "Not specified" + Total.                                                                                                                                            |

### Lines

`ItemEntryDto` and `ExpenseCategoryDto` gain `tracking_categories: [{category_id, option_id}]` (validated
shape). The DTO transformers already spread entries, so the JSON is saved with the line. A subscriber on each
document's `onCreating`/`onEditing` event (`suppressErrors: false`) validates with the engine's
`CommandTrackingCategoryValidator` (option belongs to category, active unless already on the document, category
allowed for the module, one option per category) and with Evenbooks rules:

- `TRACKING_CATEGORIES_FEATURE_NOT_ENABLED` if lines carry tags while the feature is off.
- `LOCATION_PER_TRANSACTION`: every line must have the same Location (or none). `CLASS_PER_TRANSACTION` likewise
  when `class_assignment = per_transaction`.

Unknown line fields: the pipe still whitelists (an upstream-wide behaviour other clients rely on). The fix here is
that the dimension fields are now declared on every line DTO, so they are no longer dropped. Rejecting unknown
fields globally is left as a separate decision (see gaps).

### Ledger propagation and accounting entries

GL builders copy the line's tags onto the line's ledger entry and its tax entry. Header entries (A/R, A/P,
payment account, discount, adjustment) get the tags that **every** line shares (so a per-transaction Location
reaches A/R and the bank line; a class that differs per line does not). Ledger storage already inserts
`account_transaction_tracking_categories` rows; deletes cascade.

Example: invoice, Location = North, line 1 Consulting 300 (Class Events), line 2 Hardware 200 (Class Retail):

| Account             | Debit | Credit | Tags                |
| ------------------- | ----- | ------ | ------------------- |
| Accounts Receivable | 500   |        | Location North      |
| Consulting income   |       | 300    | North, Class Events |
| Hardware income     |       | 200    | North, Class Retail |

Expense, Location South, one category Rent 1,000 Class Events: Dr Rent 1,000 (South, Events) / Cr Bank 1,000
(South, Events). Debits still equal credits; tags never change amounts.

### Report filters

Query params on every `/api/reports/*` request: `class_ids[]`, `location_ids[]`, `tracking_option_ids[]`
(all option ids) and `tracking_unassigned_category_ids[]` ("Not specified"). Semantics: options of the same
category are OR'ed, different categories are AND'ed. Implemented once: `AccountTransaction` (and, for A/R and A/P
aging, `SaleInvoice`/`Bill`) run a read-only query hook that adds a `WHERE EXISTS` on
`account_transaction_tracking_categories` when the current request (nestjs-cls) is a report request carrying these
params, or when Evenbooks code sets an explicit filter (P&L by dimension). Only `SELECT` queries are touched.
Documents (aging) match when any of their ledger rows match.

P&L by Class/Location runs the engine's P&L once per column with the explicit filter and flattens the rows.
Because the ledger's primary key allows at most one option per category per row, the option columns plus
"Not specified" add up to Total (unit-tested and checked in the invariants script).

## Edge cases

- Inactive class reused on an edited document: allowed only if that exact pair was already on it (engine rule).
- Disabling class tracking keeps tags and reports; new tags are rejected because the category is inactive.
- Deleting an option that is used on a ledger row is blocked by the engine (`..._HAS_ASSIGNMENTS`). Draft lines
  are not checked (gap): publishing such a draft then fails with a 500 on the tag FK and the whole posting rolls
  back (ledger saves are sequential and rethrow; nothing is posted without its tags).
- Unknown option ids in a report filter return 400 `TRACKING_OPTION_NOT_FOUND`; the options are resolved in JS
  once per request and the category count is bound as a constant. If a query is built without running (no
  resolution), the SQL fallback still matches nothing for an unknown id.
- Omitting `tracking_categories` on an edited line that keeps its id leaves the stored value; send `[]` to clear.

## Test plan

- Unit: line tag normalisation, common-tag computation, per-transaction rules, report filter parsing and SQL,
  P&L-by-dimension flattening and column sums, subscriber validation, GL builders emit tags.
- Invariants: enable classes+locations, post a tagged invoice and expense, assert ledger rows carry tags, P&L
  filtered by a class equals the tagged lines, columns sum to total, every posted transaction still balances.

## Upstream files touched

`ItemEntry.dto.ts`, `Expense.dto.ts`, `ItemEntry.ts`, `ExpenseCategory.model.ts` (JSON attribute),
`TrackingCategory.types.ts` (modules), six GL builders, `AccountTransaction.model.ts`, `SaleInvoice.ts`,
`Bill.ts` (query hook), `App.module.ts`. Rows in `UPSTREAM_DIFF.md`.

Also `Ledger/LedgerEntriesStorage.service.ts`: tags are inserted one row at a time (Objection array inserts are
PostgreSQL-only, so on MySQL an entry with two tags threw), and entries are saved in a sequential loop instead
of the upstream `async.queue`, which swallowed task errors. A failed entry or tag insert now rejects and aborts
the transaction.

## Known gaps (follow-ups)

- Payments (received and made), bank deposits/transfers and journal-style bank transactions have no line or header
  tags yet. Their ledger rows stay "Not specified".
- Cash-basis ledger rows (payment-time income/expense allocation) and inventory COGS rows from invoices are not
  tagged, so cash-basis P&L by Class shows them as "Not specified".
- Recurring invoices do not copy line tags to the invoices they generate.
- No header-level `location_id` shortcut: clients send the location on every line (the rule enforces it is equal).
- Report column grouping exists only for P&L. Balance Sheet by Class/Location and filters on non-ledger reports
  (sales by item, inventory) are not done. The engine report query DTOs and Swagger do not list the filter params.
- Deleting an option used only on draft lines is not blocked.
- The global pipe still silently drops other unknown fields (an upstream-wide behaviour; a separate decision).
- A/R and A/P aging filtered by Class count a mixed-class document in full under each of its classes (a document
  matches when any of its ledger rows match). Filtering by Location is exact, because the location is the same on
  every line and on the A/R / A/P entry.
- Non-ledger reports (sales/purchases by item, inventory valuation and summary, and other reports that read
  documents or inventory tables) ignore the dimension params and return the unfiltered report.
