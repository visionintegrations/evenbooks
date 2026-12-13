# M3 (second slice): Expense / Check, Bill / Pay bills, Chart of accounts

Milestone 3 in `ROADMAP.md`, after slice 1 (`m3-web-wiring.md`). The same data seam (`ds()`, `src/data/engine/*`,
`mockSource`), wire rules (camelised responses, integer cents, `ApiError`) and form patterns apply. No engine changes.

## How QuickBooks Online behaves (UX_PARITY_SPEC)

- §3.9 Expense: Payee (any contact), Payment account (bank, cash or credit card, with balance), Payment date,
  Payment method, Ref no., Location; Category details grid (Category, Description, Amount, Class); Memo; Total.
- §3.10 Check: as Expense, but the account is a bank account and Ref no. is **Check no.**
- §3.11 Bill: Vendor, Mailing address, **Terms → Due date**, Bill date, Bill no., Location; Category details and Item
  details grids; Memo; Balance due. After save: **Make payment**.
- §3.12 Pay bills: Payment account (with balance), Payment date; grid of open bills (checkbox, Payee, Ref no., Due
  date, Open balance, Payment); **Total payment amount**. Ticking a row fills its open balance.
- §4.4 Chart of accounts: Number, Name (sub-accounts indented), **Account type**, **Detail type**, balance, Action
  (Edit ▾ Make inactive). Filter Active / Inactive / All, search. Account form: name, number, account type, detail
  type (with description), **Make this a subaccount** + parent, description.
- §4.6 Expense transactions and Bills lists. §8 account type → QBO group mapping.

## Engine mapping (checked against the server DTOs; the ValidationPipe drops unknown fields)

| Screen    | Endpoint                                      | Body (camelCase)                                                                                                                                                                                           |
| --------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Expense   | `POST/PUT /api/expenses[/:id]`                | `CommandExpenseDto`: `paymentDate`, `paymentAccountId`, `payeeId`, `referenceNo`, `description` (memo), `publish: true`, `categories[{index, expenseAccountId, amount, description, trackingCategories?}]` |
| Bill      | `POST/PUT /api/bills[/:id]`                   | `CommandBillDto`: `vendorId`, `billDate`, `dueDate`, `billNumber` (always sent), `note` (memo), `open: true`, `entries[]`                                                                                  |
| Bill      | category line → `BillEntryDto`                | `{index, costAccountId, description, quantity: 1, rate: amount}` (description-only lines with a cost account; a blank description is filled with the account name because the engine rejects it otherwise) |
| Bill      | item line → `BillEntryDto`                    | `{index, itemId, description, quantity, rate}`                                                                                                                                                             |
| Pay bills | `POST /api/bill-payments`, one per vendor     | `CommandBillPaymentDTO`: `vendorId`, `paymentAccountId`, `paymentDate`, `amount` (= sum of entries), `entries[{billId, paymentAmount}]`                                                                    |
| Accounts  | `POST /api/accounts`, `PUT /api/accounts/:id` | `CreateAccountDTO` / `EditAccountDTO`: `name`, `code`, `accountType`, `description`, `parentAccountId`, `detailType` (A3 only)                                                                             |
| Accounts  | `POST /api/accounts/:id/inactivate            | activate`                                                                                                                                                                                                  | none |

Account edits send `code: null` for a blank number (an omitted `code` keeps the old number; the DTO refuses `''`).
Bill no. is required in the form: the engine checks bill numbers across all vendors, so two blank numbers collide
(and an omitted one is a 500).

Reads: `GET /api/accounts?structure=flat` (active) plus `&only_inactive=true` for inactive ones (that call also
returns active ancestors; rows are deduped by id and filtered by their own `active`). The balance is the
engine's `amount` (normal-signed) and is shown for balance-sheet accounts only, as QBO does. Open bills come from
`GET /api/bills` filtered to `is_open && due_amount > 0` (`GET /api/bills/due` is shadowed by `GET /api/bills/:id`
upstream and answers `BILL_NOT_FOUND`).

Feature detection (`engine/capabilities.ts` style, 404 = not installed, cached per session):

- **A2** `GET /api/ob/dimensions/settings`: when `trackClasses` / `trackLocations` is on, the forms show Class per line
  (or once in the header when `classAssignment = per_transaction`) and Location in the header, with options from
  `GET /api/ob/classes` / `/api/ob/locations`. Lines send `trackingCategories: [{categoryId, optionId}]`; the header
  Location (and a per-transaction Class) is copied onto every line, which is what the engine's
  `LOCATION_PER_TRANSACTION` / `CLASS_PER_TRANSACTION` rules expect.
- **A3** `GET /api/ob/account-detail-types`: the detail type column and field (with the description panel) show only
  when it answers. Without A3 the form never sends `detailType`.

Fields with no engine column are not shown for signed-in users (slice-1 rule): Payment method and Print later on
Expense/Check, Item details on Expense/Check (the engine's expense has categories only), vendor terms are a
client-side due-date helper (bills have no terms column; the built-in Net list is used and nothing is sent),
starting check no. on Pay bills, opening balance on the account form.

## Money

Line amounts are integer cents in the form (`parseMoney`, QuickMath allowed). Expense and bill category amounts are
sent with `centsToNumber`. Item lines send qty and rate; the preview rounds each line half away from zero
(`lineAmount`), as the engine does. Totals are integer sums of line cents. Pay bills: each payment is capped at the
bill's open balance; the total is the integer sum; one payment per vendor, `amount` = the sum of that vendor's
entries so nothing becomes vendor credit. Responses go through `toCents` (the engine stores 3 decimals).

## Accounting entries

None new; the engine posts. Expense 120.00 Office supplies from Checking: Dr Office supplies 120.00 / Cr Checking
120.00. Bill 300.00 (200.00 category Rent + item 2 × 50.00 Paper): Dr Rent 200.00, Dr Paper cost account 100.00 / Cr
A/P 300.00. Pay bills 300.00 from Checking: Dr A/P 300.00 / Cr Checking 300.00.

## Edge cases

- Pay bills across vendors posts one bill payment per vendor in sequence. If one fails, the earlier ones are
  saved; the screen reports which vendors were paid and keeps the failed rows selected.
- Editing an expense/bill re-sends every line (the engine replaces lines). A tag for a dimension that has since been
  turned off is not shown and is dropped on re-save (known gap).
- Expense and check share the engine's expense record, so a saved check reopens as an Expense and the list's Type
  column says Expense (the engine has no check flag).
- An account's type can't change after creation (engine rule), so the type is read-only when editing.
  Sub-account parents are limited to accounts of the same type (engine `parent_has_different_type`).
- Lists load up to 1,000 rows, as in slice 1.

## Test plan

- Vitest, pure: expense/bill form → input mapping and validation, line totals in cents, tag assignment rules,
  pay-bills selection and per-vendor grouping, chart-of-accounts tree order/indent and QBO type labels, account
  form schema.
- Vitest with stubbed `fetch`: expense, bill, bill-payment and account bodies match the DTO field names; A2/A3
  absent (404) and present; flat account merge.
- Playwright against the live stack: one spec per screen (`e2e/expenses.spec.ts`, `e2e/bills.spec.ts`,
  `e2e/chart-of-accounts.spec.ts`), each confirming the result through the API.
