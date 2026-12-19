# M7-3 Purchase orders, billable expenses with markup, 1099 tracking, mileage

Workstream: ROADMAP Milestone 7, item 3. Gap rows P1 (vendor 1099 flag and tax ID), P2 (purchase orders), P8 (billable
expenses with markup), P9 (1099 tracking) and J4 (mileage) in `GAP_ANALYSIS.md`. UX: `UX_PARITY_SPEC.md` §3.9–3.11,
§3.14, §4 (vendor form), the Expenses settings row and the report centre's 1099 / open purchase order rows.

## What the engine already has (checked 2026-12-13)

| Area              | Present                                                                                                                                                                                                                                                                                                                                                                                                                                 | Missing                                                                          |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Purchase orders   | Nothing (`grep -i purchase.?order` in `packages/server/src` = 0 hits)                                                                                                                                                                                                                                                                                                                                                                   | Whole feature                                                                    |
| Billable expenses | Dormant: `invoiced_amount` on `bills` and `expenses_transactions` (`20220429121920_create_projects_table.ts`, knex default `DECIMAL(8,2) UNSIGNED`), `Bill.billableAmount` / `Expense.billableAmount` getters and `billable` query modifiers. `items_entries.project_ref_{id,type,invoiced_amount}` is in `ItemEntryDto` but no code reads it. The A1 void registry already blocks voiding a bill or expense whose `invoicedAmount > 0` | Line-level billable flag and customer, markup, the invoice link, release on void |
| 1099              | Nothing (`grep 1099` in modules = 0 hits). The web vendor form shows disabled "Business ID no." and "Track payments for 1099" placeholders (`packages/web/src/features/vendors/VendorFormSheet.tsx`)                                                                                                                                                                                                                                    | Vendor flag, tax ID, account-to-box map, report                                  |
| Mileage           | Nothing                                                                                                                                                                                                                                                                                                                                                                                                                                 | Whole feature                                                                    |

Reusable pieces:

- **B3 invoice wrapper** (`modules/ob/DelayedTransactions/DelayedInvoices.service.ts`, `DelayedInvoiceLink.subscriber.ts`):
  server-side line append, `WeakMap` context keyed by the DTO, lock in `onCreating`, link in `onCreated`, re-match by
  line signature on plain engine edits, release on `ob.document.voided` (A1) and delete.
- **B2 index-keyed links** (`ob_estimate_invoice_lines`): the engine re-creates `items_entries` and expense category
  rows on every edit, so links key on the line `index`, never the row id.
- **A2 line fields** (`20261214130000_ob_line_tracking_categories`): the pattern for adding a column to
  `items_entries` and `expense_transaction_categories`, including the DTO and model edits the validation pipe needs.
- **`AutoIncrementOrdersService`**: reads `auto_increment` / `next_number` / `number_prefix` from any settings group, and
  `SettingsStore` accepts `ob_*` groups that are not in `constants/metable-options.ts` (A2 uses `ob_dimensions`). PO
  numbering needs no upstream edit.
- **C3 report plumbing** (`modules/ob/Reports`, `LedgerRowsReader`, web `ReportViewerPage`), and the report-catalog stubs
  `vendor-1099` and `open-purchase-orders` (`available: false`) in `packages/web/src/features/reports/catalog.ts`.
- **A1 void registry** (`modules/ob/Void/VoidDocuments.registry.ts`) and `PostedDocumentGuard`.
- **TwoFactorCrypto** (`modules/Auth/two-factor/TwoFactorCrypto.service.ts`): the AES-GCM pattern for the tax ID.
- Web: `PurchaseGrids.tsx` / `purchase-lines.ts` (shared Expense, Check and Bill grids), `AddToInvoiceDrawer.tsx` (B3),
  the `ds()` data seam, nav stubs (`/purchase-orders`, `/1099` are `planned: true`), and the disabled "Purchase order" entry in the New menu.

## Slice order (each slice is one PR)

The order changes from the suggestion. 1099 has no dependencies and fills placeholders the web already shows. Billable
lines add the line plumbing (`billable`, `billable_customer_id`) that purchase-order lines carry over to bills. Mileage
reuses the billable drawer.

| Slice           | Content                                                               | Size | Depends on            |
| --------------- | --------------------------------------------------------------------- | ---- | --------------------- |
| **M7-3a** 1099  | Vendor flag + tax ID, account → box map, summary/detail report + CSV  | M    | C3                    |
| **M7-3b** Bill. | Billable lines on expense/check/bill, markup, invoice drawer, release | L    | B3 wrapper, A1        |
| **M7-3c** PO    | Purchase orders, receive onto bill/expense, auto-close, links         | L    | M7-3b line fields, A2 |
| **M7-3d** Mile. | Vehicles, trips, rates, deduction report, billable trips              | M    | M7-3b drawer          |

Money columns are `DECIMAL(13,3)` and are compared in thousandths, as in B2/B3. Migrations go in
`packages/server/src/database/tenant/migrations/<ts>_ob_<name>.ts`, the repo's tenant migration folder used by every
`ob` module. Code goes in `packages/server/src/modules/ob/<Name>/`.

---

## M7-3a 1099 tracking (`modules/ob/Vendor1099`)

**Behaviour.** A vendor can be flagged for 1099 tracking and given a tax ID. Accounts are mapped to a form box. For a
calendar year, the report totals what was **paid** (cash basis) to flagged vendors from mapped accounts, leaves out
payments made from credit-card accounts, and flags vendors whose total reaches the box threshold.

**Data model** (`<ts>_ob_vendor_1099.ts`):

- `ob_vendor_tax_profiles`: `vendor_id` (unique, FK contacts), `track_1099` bool, `tax_id_type` (`ein`|`ssn`|null),
  `tax_id_encrypted` text null, `tax_id_last4` char(4) null, timestamps.
- `ob_1099_account_boxes`: `account_id` (unique, FK accounts), `box` (code from a constants file: `NEC-1`, `MISC-1`
  rents, `MISC-2` royalties, `MISC-3` other income, `MISC-6` medical, `MISC-10` attorney proceeds).
- Thresholds live in a constants file keyed by the payment's tax year and box (`Vendor1099.constants.ts`). A year
  after the last known one uses the last known values. Values: 600 for NEC and general MISC boxes (rents, other
  income, medical) for payments in 2024-2025, 2,000 for 2026, 2,100 for 2027 (provisional, from a draft IRS
  publication); royalties 10 and attorney gross proceeds 600 in every year. **Check these every year when the IRS
  publishes the indexed figure.** A per-company override in settings group `ob_1099` is a follow-up.
- As built: the box table is `ob_tax_form_account_boxes` and the flag column is `track_payments` (the API field stays
  `track_1099`). Identifiers with digits after an underscore do not round-trip through the tenant snake/camel mappers.

**API**

| Method | Path                              | Notes                                                                                                                  |
| ------ | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| GET    | `/ob/vendors/:id/tax-profile`     | `{track_1099, tax_id_type, tax_id_masked}`, never the full ID                                                          |
| PUT    | `/ob/vendors/:id/tax-profile`     | `{track_1099, tax_id_type?, tax_id?}`; `tax_id: null` clears it                                                        |
| GET    | `/ob/1099/boxes`                  | box codes, names, threshold for `?year`                                                                                |
| GET    | `/ob/1099/account-boxes` / PUT    | list / replace the whole mapping `[{account_id, box}]`                                                                 |
| GET    | `/ob/reports/1099-summary`        | `?year&include=above_threshold\|all`: vendor × box totals, missing-ID flags                                            |
| GET    | `/ob/reports/1099-detail`         | `?year&vendor_id?`: one row per allocated payment line, plus `excluded`                                                |
| GET    | `/ob/reports/1099-summary/export` | CSV for a filing service; full tax IDs only with the `Vendor1099Export` ability, every export written to the audit log |

Errors: `VENDOR_NOT_FOUND` (404), `TAX_ID_INVALID` (9 digits after removing dashes), `TAX_ID_ENCRYPTION_UNAVAILABLE`
(no key configured), `ACCOUNT_NOT_EXPENSE_TYPE`, `BOX_UNKNOWN`, `YEAR_INVALID`.

**Report rules** (no posting, read-only from the ledger and documents):

- Sources: **expenses/checks** (each category line whose account is mapped, dated `payment_date`) and **bill payments**
  (each payment entry is spread over the paid bill's lines in proportion to line amount ÷ bill total. Rounding uses
  the largest remainder to the cent, so allocations sum exactly to the payment, dated `payment_date`).
- Exclusions, each listed in `excluded` with a reason: payment account type `credit-card`; voided documents (A1
  `ob_voids`); draft (unpublished) expenses; vendor-credit applications, which are not cash. Manual journals are left
  out.
- The year runs from 1 January to 31 December, whatever the fiscal year. Amounts are in base currency (`local_amount` / ledger).

**Worked example** (year 2026, vendor V tracked, account "Contract labor" → `NEC-1`, "Rent" → `MISC-1`):

1. Bill B-1 (Nov 2025): Contract labor 600.00 + Rent 400.00 = 1,000.00. GL: Dr Contract labor 600 / Dr Rent 400 / Cr A/P 1,000.
2. Bill payment 2026-01-10, 500.00 from Checking: Dr A/P 500 / Cr Checking 500. Allocated NEC-1 300.00, MISC-1 200.00.
3. Check 2026-03-01, Contract labor 2,000.00 from Checking: NEC-1 +2,000.00.
4. Expense 2026-04-01, Contract labor 900.00 on a credit card: excluded (`credit-card`).
5. Summary for V: NEC-1 2,300.00, MISC-1 200.00. The 2025 bill date doesn't matter; what counts is the 2026 payment date.

**Web**

- Vendor form (Additional info, in this order): Business ID no. (masked once saved, with a "Replace" action), Track
  payments for 1099. Vendor list: optional "1099 tracking" column and a "1099 vendors" filter.
- **Taxes → 1099 filings** (`/1099`), four steps: tax year → map accounts to boxes (expense accounts grid with a box
  select) → review vendors (tracked vendors, totals and missing tax IDs) → summary with Export CSV. The explanatory text is our own.
- Reports: turn on `vendor-1099` (detail) and add "1099 Contractor Summary" under _Expenses and purchases_.

**Sources** (thresholds, checked 2026-12-13):

- P.L. 119-21 §70433: https://www.govinfo.gov/content/pkg/PLAW-119publ21/html/PLAW-119publ21.htm (applies to payments
  after Dec 31, 2025; indexed for calendar years after 2026, base year 2025)
- Instructions for Forms 1099-MISC and 1099-NEC: https://www.irs.gov/instructions/i1099mec
- 2025 instructions: https://www.irs.gov/pub/irs-prior/i1099mec--2025.pdf
- Draft Pub 15 for the 2027 figure: https://www.irs.gov/pub/irs-dft/p15--dft.pdf

**As built (M7-3a).** `PUT /ob/1099/account-boxes` takes `{mappings: [{account_id, box}]}`. The 1099 controllers skip the
global key serializer because box codes (`NEC-1`) are object keys, so requests and responses are snake_case as written
here. The export permission is the `Export1099TaxIds` ability on the Vendor subject (off by default; admins have it);
without it `full_tax_ids=true` answers `EXPORT_FULL_TAX_IDS_FORBIDDEN` (403). A missing key answers
`TAX_ID_ENCRYPTION_UNAVAILABLE` with status 422. The detail report also returns `allocation_checks` (payment amount and
allocated total per bill payment entry). Vendor-credit applications show in `excluded` with reason `vendor_credit`.
A bill's tax and adjustments take their share of each payment (not reported); a bill-level discount lowers every line
in proportion.

**Acceptance tests**

1. PUT tax profile stores the ID encrypted. GET returns only `***-**-1234`, and the DB column is not plaintext.
2. Without the encryption key, PUT with `tax_id` answers `TAX_ID_ENCRYPTION_UNAVAILABLE`. The `track_1099` flag alone still saves.
3. The worked example gives NEC-1 2,300.00 and MISC-1 200.00. The card expense appears under `excluded`.
4. A partial bill payment allocates proportionally, and the allocations sum exactly to the payment (0.01 rounding case: 100.00 over three equal lines).
5. Voiding the bill payment removes it from the year. Untracked vendors and unmapped accounts never appear.
6. Summary totals per vendor equal the sum of that vendor's detail rows. `include=above_threshold` hides vendors below the threshold.
7. The CSV export of full IDs needs the ability and writes an audit-log row.

## M7-3b Billable expenses with markup (`modules/ob/Billables`)

**Behaviour.** A category or item line on an expense, check or bill can be marked **Billable** with a **Customer**.
Once the document is posted (expense published, bill opened), the line becomes an _unbilled charge_ for that
customer. The invoice's "Add to invoice" drawer lists the charges. Each one has a markup % that starts at the company
default and can be changed before adding. Adding a charge bills it. Voiding or deleting the invoice releases it.

**Account decision.** Engine invoice lines must credit an **income** account (`ItemsEntries.service.ts`,
`ENTRIES_ACCOUNT_TYPE_INVALID`), so we don't offer the "credit the original expense account" option. Settings group
`ob_billable`: `enabled`, `default_markup_percent` (0), `income_account_id`, `markup_account_id`. The first time
`enabled` is turned on, an income account "Billable Expense Income" (slug `ob-billable-expense-income`) is created if
none exists. It is created at that point, not by the migration, because migrations run before the core seeds (A5
gotcha). By default `markup_account_id` is the same account. When the two differ, the invoice gets a second line,
"Markup".

**Data model** (`<ts>_ob_billables.ts`):

- `items_entries` and `expense_transaction_categories`: add `billable` bool default false and `billable_customer_id`
  int null (FK contacts). Widen `bills.invoiced_amount` and `expenses_transactions.invoiced_amount` to `DECIMAL(13,3)`
  (they were `DECIMAL(8,2) UNSIGNED`).
- `ob_billable_charges`: `id`, `source_type` (a plain varchar, not a DB enum: `expense`|`bill`|`trip`|`time`; `trip` is
  used in M7-3d, `time` by Projects/time tracking in M7-2), `source_id`, `source_line_index`, `project_id` int null
  (indexed, copied from the source line's existing `projectId`), `customer_id`, `description`, `cost_amount`, `currency_code`, `status` (`unbilled`|`billed`), `markup_percent`
  DECIMAL(7,3) null, `markup_amount`, `invoice_id` null, `invoice_line_index` null, `billed_at`, timestamps. Unique
  (`source_type`, `source_id`, `source_line_index`). Index (`customer_id`, `status`).
- Charges are rebuilt for one source in that source's `onCreated`/`onEdited`/`onPublished`/`onOpened` subscriber
  (`suppressErrors: false`, same trx). The rebuild keeps billed rows untouched and upserts unbilled rows from the
  current lines. It deletes unbilled rows whose line is gone or no longer billable.

**Rules**

- The customer must be an active customer. Inventory items are rejected (`BILLABLE_INVENTORY_ITEM`), because the
  invoice line would have to relieve stock a second time. Lines on draft sources are stored but produce no charge.
- A **billed** source line is locked. Changing its amount, account, customer or billable flag, or removing it, answers
  `BILLABLE_LINE_BILLED`. The source's `invoiced_amount` holds the billed cost, so the existing A1 void guard blocks
  voiding the source until the invoice is voided.
- Invoice create/edit goes through the B3 wrappers `POST /ob/sale-invoices` and `PUT /ob/sale-invoices/:id`, extended
  with `billable_charges: [{id, markup_percent?}]`. The wrapper appends one description-only line per charge
  (`sell_account_id` = income account, `quantity` 1, `rate` = cost + markup), or two lines if the markup account
  differs. `onSaleInvoiceCreating` locks the charge rows `FOR UPDATE`, sorted by id, and requires: unbilled, same
  customer, same currency, unchanged since read. `onCreated` marks them billed with `invoice_line_index` and
  increments the source `invoiced_amount` by `cost_amount`.
- Plain engine invoice edits re-match the way B3 does: by sell account, description and sign at the stored index. If a
  line is gone, its charge is released. If the user changed the billed amount on the invoice, the link stays and
  `markup_amount` becomes the line amount minus the cost.
- Invoice voided (A1 `ob.document.voided`) or a draft invoice deleted: every linked charge goes back to `unbilled`
  and the sources' `invoiced_amount` is decremented. A source voided while unbilled: its charges are deleted (they
  were never posted).

**Worked example** (default markup 10 %, one income account):

| Step                                     | Debit                          | Credit                                          |
| ---------------------------------------- | ------------------------------ | ----------------------------------------------- |
| Expense: Materials 200.00, billable to C | Materials 200.00               | Checking 200.00                                 |
| Invoice INV-7 pulls it (markup 10 %)     | A/R (C) 220.00                 | Billable Expense Income 220.00                  |
| With separate markup account             | A/R (C) 220.00                 | Billable Exp. Inc. 200.00 / Markup Income 20.00 |
| Void INV-7 (A1 reversing entry)          | Billable Expense Income 220.00 | A/R (C) 220.00                                  |

Net after the invoice: income 220.00, expense 200.00. The charge returns to `unbilled` after the void. Each row balances.

**API**: `GET /ob/billable-charges?customer_id&status` (drawer source), `GET /ob/billable-charges/:id`,
`GET/PUT /ob/billable/settings`. Errors: `BILLABLE_DISABLED`, `BILLABLE_CUSTOMER_REQUIRED`, `BILLABLE_INVENTORY_ITEM`,
`BILLABLE_LINE_BILLED`, `BILLABLE_CHARGE_NOT_FOUND` (404), `BILLABLE_CHARGE_NOT_OPEN`, `BILLABLE_CUSTOMER_MISMATCH`,
`BILLABLE_CURRENCY_MISMATCH`, `BILLABLE_CHARGE_CHANGED`, `BILLABLE_MARKUP_INVALID` (below 0 or above 1000 %).

**Web**: Expense, Check and Bill grids (`PurchaseGrids.tsx`) gain **Billable** (checkbox) and **Customer** columns
after Amount, before Class, on both the category and item grids, shown when `ob_billable.enabled`. Invoice
`AddToInvoiceDrawer` gets a "Billable expenses" section (date, source, description, cost, markup %, amount). Settings
→ Expenses: on/off switch, default markup %, income account, markup account.

**Acceptance tests**

1. A billable line on a published expense creates one unbilled charge. Trial balance and P&L don't change.
2. A billable line on a draft bill creates no charge. Opening the bill creates it.
3. An invoice that pulls the charge at 10 % posts Dr A/R 220 / Cr income 220. The charge is billed, and the expense `invoiced_amount` is 200.
4. Voiding the invoice returns the charge to unbilled and sets `invoiced_amount` to 0. The charge can then go on a new invoice.
5. Voiding the expense while billed answers 400 (existing A1 guard). After the invoice is voided, the expense void succeeds and deletes the charge.
6. Editing a billed line's amount answers `BILLABLE_LINE_BILLED`. Editing its memo succeeds.
7. Two parallel invoices that pull the same charge: exactly one succeeds, and the other fails `BILLABLE_CHARGE_NOT_OPEN` with nothing written.
8. Separate markup account: two invoice lines, and the totals tie out.
9. A plain engine `PUT /sale-invoices/:id` that drops the pulled line releases the charge.
10. Inventory item lines marked billable are rejected.
11. Editing the invoice the way the web form does (lines without `sellAccountId`, product-less lines with
    `itemId: null`) keeps its charges billed: a product-less line sent without an account keeps the account of the
    saved line it came from (`keepItemlessLineAccounts`, called from `EditSaleInvoice.validate`). Changing the markup
    line's amount moves the charge's markup with it.

## M7-3c Purchase orders (`modules/ob/PurchaseOrders`)

**Behaviour.** A purchase order is a non-posting order to a vendor, with category lines and item lines. It is
received in full or in part, line by line, onto a bill, an expense or a check through an "Add to bill" drawer. A line
is received when its received quantity (item lines) or received amount (category lines) reaches the ordered value.
The order closes automatically when every line is received or manually closed, and re-opens when a receipt is voided
or deleted. Receiving more than ordered is allowed (prices change) and simply closes the line.

**Data model** (`<ts>_ob_purchase_orders.ts`):

- `ob_purchase_orders`: `id`, `po_number` (unique), `vendor_id`, `po_date`, `ship_to_customer_id` null,
  `shipping_address`, `ship_via`, `vendor_message`, `memo`, `currency_code`, `exchange_rate`, `total`, `status`
  (`open`|`closed`), `closed_manually_at` null, `user_id`, timestamps.
- `ob_purchase_order_lines`: `id`, `purchase_order_id` (FK, cascade), `index`, `line_type` (`category`|`item`),
  `account_id` null, `item_id` null, `description`, `quantity`, `rate`, `amount`, `billable`, `billable_customer_id`,
  `tracking_categories` JSON (A2), `received_quantity`, `received_amount`, `closed` bool.
- `ob_purchase_order_receipts`: `id`, `purchase_order_id`, `purchase_order_line_id`, `document_type` (`bill`|`expense`),
  `document_id`, `document_line_index`, `quantity`, `amount`. Unique (`purchase_order_line_id`, `document_type`,
  `document_id`, `document_line_index`). `received_*` on the line is always recomputed from this table, never
  incremented, which keeps it idempotent across edits.
- Numbering: settings group `ob_purchase_orders` (`auto_increment` true, `next_number` "1001", `number_prefix` "")
  through `AutoIncrementOrdersService`. A number typed by hand must be unique (`PO_NUMBER_EXISTS`).

**API**

| Method | Path                                       | Notes                                                                                     |
| ------ | ------------------------------------------ | ----------------------------------------------------------------------------------------- |
| GET    | `/ob/purchase-orders`                      | `?vendor_id&status&from_date&to_date&page&page_size` (max 200)                            |
| GET    | `/ob/purchase-orders/:id`                  | lines with `received_quantity`, `received_amount`, `remaining`, linked documents          |
| POST   | `/ob/purchase-orders`                      | header + `lines`; `po_number` optional when auto-increment is on                          |
| PUT    | `/ob/purchase-orders/:id`                  | received lines can't drop below what was received or change item/account                  |
| POST   | `/ob/purchase-orders/:id/close` / `reopen` | manual close (also per line: `{line_ids}`)                                                |
| DELETE | `/ob/purchase-orders/:id`                  | only with no receipts (non-posting, so a hard delete is fine)                             |
| POST   | `/ob/bills`, PUT `/ob/bills/:id`           | engine bill body + `purchase_order_lines: [{purchase_order_line_id, quantity?, amount?}]` |
| POST   | `/ob/expenses`, PUT `/ob/expenses/:id`     | same for expense/check. Item PO lines become category lines on the item's cost account    |
| GET    | `/ob/bills/:id/purchase-orders`            | linked POs for the bill header ("Linked: PO 1004"); same for `/ob/expenses/:id`           |
| GET    | `/ob/reports/open-purchase-orders`         | open lines with ordered, received, remaining                                              |

The bill/expense wrappers follow B3 exactly. Lines are appended on the server (copying `billable`,
`billable_customer_id` and tracking categories), the engine service runs with no outer trx, and the context travels in
a `WeakMap` keyed by the DTO. `onBillCreating`/`onExpenseCreating` lock the PO rows `FOR UPDATE` (sorted by id) and
check the vendor, open status and line ownership. `onCreated`/`onEdited` write the receipts and recompute status.
Edits re-match receipts by entry id first, then (no ids) by item/account plus identical figures (see the
implementation decisions). An unmatched receipt is removed and its PO re-opens.
Inventory item lines can only be received onto a **bill** (`PO_ITEM_NEEDS_BILL` on an expense), so the engine's own
bill moves the stock.

Errors: `PO_NOT_FOUND` (404), `PO_LINE_NOT_FOUND`, `PO_CLOSED`, `PO_LINE_CLOSED`, `PO_VENDOR_MISMATCH`,
`PO_CURRENCY_MISMATCH`, `PO_NUMBER_EXISTS`, `PO_LINES_REQUIRED`, `PO_LINE_INVALID`, `PO_HAS_RECEIPTS`,
`PO_LINE_BELOW_RECEIVED`, `PO_ITEM_NEEDS_BILL`, `PO_CHANGED`.

**Posting.** The purchase order itself posts **nothing**: it is never written to `accounts_transactions`,
`items_entries` or `inventory_transactions`. The bill posts as an ordinary engine bill.

| Step                                                        | Debit                          | Credit          |
| ----------------------------------------------------------- | ------------------------------ | --------------- |
| PO 1001: 10 × Widget @ 5.00 + Freight 30.00 = 80.00         | none                           | none            |
| Bill B-9 receives 6 Widgets (30.00) + Freight (30.00)       | Inventory 30.00, Freight 30.00 | A/P 60.00       |
| PO status: Widget 6/10 received; Freight received; **open** |                                |                 |
| Bill B-10 receives the remaining 4 Widgets (20.00)          | Inventory 20.00                | A/P 20.00       |
| PO **closed** automatically                                 |                                |                 |
| Void B-10 (A1 reversal)                                     | A/P 20.00                      | Inventory 20.00 |
| PO **re-opens**, Widget 6/10                                |                                |                 |

**Web**: PO form `/purchase-orders/new` (spec §3.14 field order: Vendor, Email, Purchase Order status, Mailing address,
Ship to, Shipping address, Purchase Order date, Ship via, Class/Location, Purchase Order no.; category and item grids
with Received and Closed indicators; footer: Your message to vendor, Memo). Bill/Expense/Check forms: a right-side
drawer listing the vendor's open POs, with "Add" per PO or per line and editable quantity/amount. Expense transactions
list: "Purchase orders" type filter and PO rows. Vendor row menu: "Create purchase order". New menu: enable "Purchase
order". Report catalog: turn on `open-purchase-orders`. Email/PDF of a PO is deferred to a follow-up.

**Acceptance tests**

1. Creating, editing, closing and deleting a PO leaves the trial balance unchanged and writes no ledger or inventory rows.
2. Auto-numbering gives 1001, 1002. A duplicate typed number is rejected.
3. The worked example: partial receipt keeps the PO open, the second bill closes it, and voiding that bill re-opens it with 6/10.
4. An expense from a category PO line closes that line. An inventory item line onto an expense answers `PO_ITEM_NEEDS_BILL`.
5. A billable PO line carries `billable` + customer onto the bill line, and an M7-3b charge appears once the bill is opened.
6. A plain engine bill edit that removes the received line removes the receipt and re-opens the PO.
7. Parallel bills receiving the last 4 Widgets: both may succeed (over-receipt is allowed), `received_quantity` = 4 + 4,
   and no deadlock or 500.
8. Editing a PO line below its received quantity answers `PO_LINE_BELOW_RECEIVED`. Deleting a PO with receipts answers `PO_HAS_RECEIPTS`.
9. A bill for another vendor can't receive the PO (`PO_VENDOR_MISMATCH`).

**Implementation decisions (M7-3c, 2026-12-14).** Where the note above was silent or could not be followed literally:

- `/ob/bills` and `/ob/expenses` did not exist before this slice (3b validates billable lines in engine subscribers, not
  in a wrapper), so 3c adds them in `modules/ob/PurchaseOrders`. Without `purchase_order_lines` they are plain pass-throughs.
- A body that carries `purchase_order_lines`, or an `/ob` edit that would change or remove receipts already on the
  document, also needs the PO edit permission (Bill `Edit`, which every PO endpoint uses), because it changes the purchase order.
- Receipts carry `document_entry_id` (the bill entry / expense category id they sit on) and the line signature at
  receive time, `document_item_id` and `document_account_id`. On every bill/expense edit (`onEdited`, and the `/ob`
  permission pre-check) receipts are re-matched to the saved lines, each line claimed once, in two steps:
  1. **Identity.** Edit bodies may carry each line's `id` (`entries[].id` on bills, `categories[].id` on expenses;
     edit DTOs only, stripped on create). The engine's `upsertGraph` then keeps those entries and their ids. When the
     body carries ids, a receipt with a stored entry id follows that entry, at whatever quantity/amount it now has, as
     long as the item (item receipts) or account (category receipts) is unchanged. If the entry was deleted or its item
     or account changed, the receipt is removed. It never moves to another line. The web sends the ids it loaded on
     every edit.
  2. **Fallback** (no ids in the body, e.g. older clients, integrations, the classic UI; or a receipt row written
     before entry ids were stored). A receipt matches only a line with the same item/account **and** the same
     quantity and amount (category receipts: the same amount): first one at the receipt's stored index, else the first
     free one in document order. Otherwise the receipt is removed. It is never attached to a line with different
     figures, so a line that was never received can't become received (deleting received line 1 next to an
     unreceived line 2 of the same item but another quantity removes the receipt). Consequence: if a received line's
     quantity changes and an identical unreceived line exists, the receipt stays on the identical figures (the other
     line). The PO's received total is unchanged.
     A kept receipt stores its new index and entry id and follows the line's current quantity and amount (identity step:
     a price or quantity change on the bill shows on the PO).
- **Entry ids are checked.** An edit body may only name lines of the document being edited.
  `PurchaseOrderReceiptsSubscriber` refuses any other id in `onBillEditing`/`onExpenseEditing`
  (`ENTRIES_IDS_NOT_FOUND`, 400), before the engine's upsert. The engine also checks bill ids itself
  (`validateEntriesIdsExistance`), and objection's `upsertGraph` refuses a child id that isn't in the relation.
  Tenants have separate databases, so an id can't reach another tenant.
- Item lines are received by quantity (the bill line uses the PO rate; the user can change the rate on the bill
  afterwards), category lines by amount. Item lines received onto an expense keep the received quantity and take the
  amount from the expense line.
- The wrapper refuses lines that are already received or closed (`PO_LINE_CLOSED`) and closed POs (`PO_CLOSED`) when
  it reads them. The locked re-check in `onCreating`/`onEditing` refuses only manual closes, vendor changes and changed
  item/account (`PO_CHANGED`). So two parallel bills for the last 4 units both succeed (acceptance test 7), and the line
  ends at 14/10.
- Expense receipts count from the moment the expense is saved. A draft bill keeps its PO links but counts as received
  only once it is opened. A void or delete removes them. A PO closed by hand stays closed when a receipt goes away;
  re-open it by hand.
- Automatic numbering is on unless `ob_purchase_orders.auto_increment` is set to false. With it off, a blank number
  answers `PO_NUMBER_REQUIRED` (a new error). An unknown or non-vendor contact answers `PO_VENDOR_NOT_FOUND`.
- A PO's vendor cannot change once anything has been received (`PO_VENDOR_MISMATCH`), and a bill or expense that has
  received PO lines cannot move to another vendor.

**Follow-ups (M7-3c).**

- An e2e for the bill approval path with PO lines.
- An e2e that edits a draft bill with PO links.
- An Open POs hint when a line is already linked to a draft bill.
- Unpublished expenses still count as receipts immediately.
- Lock ordering in `onBillOpened`.

## M7-3d Mileage (`modules/ob/Mileage`)

**Behaviour.** The user keeps a list of vehicles and logs trips. Each trip has a date, vehicle, miles, purpose type
(business or personal), purpose text and optional start/end places. A business trip can name a customer and be marked
billable. The deduction report multiplies business miles by the standard rate in force on each trip date. Trips post
nothing. A billable trip becomes an M7-3b charge (`source_type = 'trip'`, cost = miles × the company's billable
mileage rate), and only the invoice that bills it posts.

**Data model** (`<ts>_ob_mileage.ts`): `ob_vehicles` (`id`, `name`, `description`, `active`, timestamps);
`ob_trips` (`id`, `trip_date`, `vehicle_id`, `miles` DECIMAL(10,2) > 0, `purpose_type` `business`|`personal`,
`purpose`, `start_place`, `end_place`, `customer_id` null, `billable` bool, `user_id`, timestamps);
`ob_mileage_rates` (`id`, `effective_from` date unique, `rate_per_mile` DECIMAL(13,4)). The rates table uses an
effective-from date rather than a year because a published rate can change mid-year. Settings group `ob_mileage`:
`billable_rate_per_mile`, `billable_income_account_id` (default: the M7-3b income account).

**API**: CRUD `/ob/vehicles`, `/ob/trips` (`?from_date&to_date&vehicle_id&purpose_type&customer_id`),
`/ob/mileage-rates`; `GET /ob/reports/mileage-deduction?from_date&to_date&vehicle_id?` (per vehicle: business miles,
personal miles, deduction, plus rows). Errors: `TRIP_NOT_FOUND` (404), `TRIP_BILLED` (edit/delete blocked while billed),
`TRIP_MILES_INVALID`, `TRIP_BILLABLE_NEEDS_CUSTOMER`, `TRIP_PERSONAL_NOT_BILLABLE`, `MILEAGE_RATE_MISSING` (the report
names the dates that have no rate), `VEHICLE_IN_USE` (delete blocked; make it inactive instead).

**Worked example**: rates 0.700 from 2025-01-01. Trips: 120 mi business (billable to C), 40 mi personal. Deduction =
120 × 0.700 = 84.00. GL: none. Billing the trip at a billable rate of 0.800: Dr A/R (C) 96.00 / Cr Billable Expense
Income 96.00. Voiding that invoice reverses it, and the trip becomes unbilled and editable again.

**Web**: Expenses → **Mileage** tab (`/mileage`): trips list (Date, Vehicle, Purpose type, Miles, Purpose, Customer,
Deduction), "Add trip" form in that field order with a Billable checkbox when a customer is chosen, and a Vehicles
sub-tab. Settings → Expenses → Mileage: rate table and billable rate. Report catalog: "Mileage Deduction" under
_Expenses and purchases_. The invoice drawer's billable section shows trips.

**Acceptance tests**

1. Trips and vehicles create no ledger rows, and the trial balance is unchanged.
2. The deduction uses the rate in force on each trip date. A rate change on 1 July splits correctly.
3. A missing rate answers `MILEAGE_RATE_MISSING` with the dates, never a silent zero.
4. A billable trip appears in the drawer. Invoicing it posts miles × billable rate and locks the trip. Voiding releases it.
5. A personal trip can't be billable. A billable trip needs a customer.

**M7-3d slicing** (decided 2026-12-14)

- **3d-a engine** (this PR): `modules/ob/Mileage`, tenant migration `20261224120000_ob_mileage.ts`, CRUD for
  `/ob/vehicles`, `/ob/trips` and `/ob/mileage-rates`, `GET/PUT /ob/mileage-settings` (group `ob_mileage`, stored
  only: nothing reads it until 3d-c), and `GET /ob/reports/mileage-deduction`. Role subject `Mileage` with `View`
  (lists, settings, report) and `Manage` (add, edit, delete); settings edits need Preferences `Mutate`. Billable trips
  are stored and validated (`TRIP_PERSONAL_NOT_BILLABLE`, `TRIP_BILLABLE_NEEDS_CUSTOMER`) but create no charge yet.
  `TRIP_BILLED` is reserved as a constant only.
- **3d-b web**: Expenses → Mileage (`/mileage`) trips list and form, Vehicles sub-tab, Settings → Expenses →
  Mileage (rate table, billable rate), and the "Mileage Deduction" report in the catalog.
- **3d-c billable trips**: after Team Core's `ob_billable_charges` work (PR #48) merges. Billable trips become
  M7-3b charges (`source_type = 'trip'`), `TRIP_BILLED` blocks edit/delete while billed, and the invariant "a billed
  trip links to exactly one non-void invoice" is added then.

**3d-b web** (built 2026-12-14, `packages/web/src/features/mileage`)

- Expenses & Bills → **Mileage** (`/mileage`, nav link after Vendors): Trips tab with From/To, Vehicle, Purpose type
  and Customer filters, server paging (50 a page, `page`/`page_size`) and columns Date, Vehicle, Purpose type,
  Miles, Purpose, Customer, Deduction. A business trip no rate covers shows "No rate" with a hint and a link to the
  rate table. "Add trip" / edit drawer in that field order, then Start and End place. The Billable box appears only
  for a business trip with a customer; it is stored only. Delete asks first. Vehicles tab (`?tab=vehicles`): add,
  edit, make inactive/active, delete; `VEHICLE_IN_USE` is shown as a notice that suggests making it inactive.
- Settings → Expenses: **Mileage rates** (table editor; deletes, then edits, then new rates are sent) and
  **Billable mileage** (rate per mile and an income or other-income account). Rates need Mileage Manage, the billable
  section Preferences Mutate; write actions are hidden otherwise, as the engine checks.
- Report centre → Expenses and purchases → **Mileage Deduction** (own screen, not a saved-report type): rows per
  vehicle with the rate used, vehicle subtotals and a grand total. `MILEAGE_RATE_MISSING` lists the uncovered dates
  (the web keeps service-error payloads on `ApiError.payloads`).
- Exact values: miles (hundredths) and rates (ten-thousandths) are integers in the web (`lib/scaled.ts`), parsed
  from text digit by digit and sent as decimal strings; more decimals than the column holds are refused, never
  rounded. Engine error codes map to our own messages in `lib/api/errors.ts`. Sample data mirrors the engine rules.
- `DataTable` gained an optional `serverPage` prop for server-side paging.

**3d-b follow-ups**

- Billing: done in 3d-c (see "3d-c design (built)"): the invoice billable drawer lists trip charges, the Trips list
  has a Billing column, and a billed trip's form locks its billing fields (`TRIP_BILLED`) and hides Delete.
- Customer page: no trips tab yet; the Trips list's customer filter covers it for now.
- Report: no Customize panel, saving, export or print yet (own screen, like the 1099 reports); customer names are
  not on report rows because the engine returns only `customer_id` there.
- The trips list has no column sorting across pages (engine order is newest first); the table sorts the shown page only.
- Live-engine e2e: `e2e/mileage.spec.ts` runs on sample data; a live-stack spec can follow once the engine PR merges.

**3d-c design (built)** (2026-12-14, `modules/ob/Mileage` + `modules/ob/Billables`)

- **No migration.** `ob_billable_charges.source_type` is a plain varchar that already allows `trip`. A trip's charge
  is the row (`source_type = 'trip'`, `source_id` = trip id, `source_line_index` = 1); the existing unique key keeps
  it to one charge per trip. Trip rows gain nothing: a trip's billing state is read from its charge.
- **When a charge exists.** A trip has one unbilled charge while it is a business trip, marked billable, with a
  customer, and `ob_mileage.billable_rate_per_mile` is set. Cost = miles × billable rate, worked out in integers
  (hundredths × ten-thousandths) and rounded half up to cents (120 × 0.8000 = 96.00). Currency is the company's base
  currency (the rate is in it), so a customer in another currency gets `BILLABLE_CURRENCY_MISMATCH` at invoicing. The
  charge description (copied onto the invoice line) is `Mileage <date>: <miles> mi at <rate>/mi`, then `, <purpose>`
  when there is one.
- **Sync.** Trip create/edit/delete runs in one transaction that locks the trip row, then its charge (`FOR UPDATE`),
  and creates, updates or deletes the unbilled charge to match. Every change bumps the charge's `updated_at`, so an
  invoice save racing with the edit fails `BILLABLE_CHARGE_CHANGED` (the M7-3b version check) instead of billing the
  old amount (unit test: `Billables.trips.spec.ts`, "trip edit racing an invoice save"). Trips saved before 3d-c
  get their charge the next time the trip or the billable rate is saved; until then they report `not_priced`
  (reads never write a charge).
- **Rate capture: at invoicing.** Unbilled trip charges follow the current billable rate: saving
  `billable_rate_per_mile` re-prices every unbilled trip charge (and creates missing ones) in the same transaction
  that saves the setting. Clearing the rate removes the unbilled trip charges. Once a charge is billed its cost is
  frozen; a later rate change never touches it. When a billed trip charge is released (invoice voided or deleted,
  or its line taken off an edited invoice), `BillableChargesService.releaseCharges` emits
  `ob.billable.chargesReleased` inside the release transaction, and the mileage module re-prices the charge at the
  current rate (or removes it when the rate is cleared or the trip is no longer billable). Expense and bill
  releases are unchanged. Reason: the rate is a price list value, and the user expects the drawer to show today's
  price until the trip is actually billed (like an item's sales price on an unsent invoice).
- **Markup: none on trips.** The billable mileage rate already is the selling price, so trip charges are billed at
  cost (the worked example bills 96.00, not 96.00 + default markup). The invoice wrapper ignores the default markup
  for trip charges and answers `BILLABLE_MARKUP_INVALID` (payload `reason: 'trip'`) if a non-zero markup is sent for
  one. No markup line is ever added for a trip. Editing an invoice: a kept trip line whose amount no longer equals
  the charge cost is refused the same way (`BILLABLE_MARKUP_INVALID`, payload `value` = the difference,
  `reason: 'trip'`, `id`). We refuse rather than pin the markup to 0 because the invoice line would then differ
  from cost + markup, which breaks the M7-3b rule that billable lines equal their linked cost + markup.
- **Income account.** A trip line credits `ob_mileage.billable_income_account_id`, or, when that is empty, the M7-3b
  income account (`ob_billable.income_account_id`, "Billable Expense Income" by default). Saving a mileage income
  account that is missing or not an income / other-income account answers `MILEAGE_ACCOUNT_INVALID` (same rule as
  M7-3b's `BILLABLE_ACCOUNT_INVALID`). The type is checked again each time an invoice pulls a trip charge: if the
  account is gone or no longer income / other-income, the line **falls back** to the billable expense income account
  (rather than refusing the invoice), so a later account edit never blocks billing. Invoicing needs billable
  expenses turned on (`BILLABLE_DISABLED` otherwise), as for every M7-3b charge.
- **Billing and release.** The invoice path is M7-3b's, unchanged: the B3 wrapper adds one line per charge,
  `onCreated` marks it billed, A1 void or deleting the invoice returns it to unbilled. Trips have no
  `invoiced_amount`, so the source total step is skipped for them.
- **Lock (`TRIP_BILLED`, 400).** While the charge is billed: deleting the trip, or changing its date, vehicle,
  miles, purpose type, customer or billable flag answers `TRIP_BILLED` (payload `fields`, `invoiceId`). Purpose,
  start and end place stay editable (notes only; the billed invoice line keeps its text). After the invoice is
  voided the trip can be edited again.
- **API.** Trip responses gain `billing_status` (`not_billable` | `no_rate` | `not_priced` | `unbilled` | `billed`;
  `not_priced` = billable with a rate set but no charge yet, a trip saved before 3d-c),
  `billable_charge_id`, `billable_amount` (the charge cost, or null) and `invoice_id`. `GET /ob/billable-charges`
  returns trip charges like the others; `source_date` is the trip date and `source_number` is null. Cost and source
  fields of a trip charge need Mileage View (redacted otherwise, as for expense/bill View). No new error codes.
- **Web.** The invoice drawer lists trip charges in the billable section (source "Mileage", markup shown as "None"
  and not editable, sent as 0 %; added rows say "Mileage rate"). The Trips list gets a Billing column (Billed /
  Not yet billed with the amount / No billable rate / Not ready to bill, with a hint to save the trip or the
  billable rate again) and hides Delete for a billed trip. The trip form shows a notice
  and disables the locked fields for a billed trip; `TRIP_BILLED` maps to our own message in `lib/api/errors.ts`.
  Sample data mirrors the engine (a seeded trip charge, sync on trip and rate saves, the same lock).
- **Invariant (M7-3d-c).** A billed trip links to exactly one non-void invoice; an unbilled trip charge to none.
  Live worked example on a fresh company: billable rate 0.8, a 120 mi billable trip → charge 96.00 → invoice posts
  Dr A/R 96.00 / Cr income 96.00 and the trip is locked (`TRIP_BILLED`); void → the charge is unbilled and the trip
  edit succeeds.

**Rounding.** Each business trip's deduction is miles × the rate in force on its date, rounded half up to cents.
The report's vehicle and grand totals are the sums of those rounded trip amounts, so the trip rows always add up to
the totals shown. The arithmetic is exact (miles in hundredths, rates in ten-thousandths, integer maths), never JS
floats. Miles with more than 2 decimals or rates with more than 4 are refused rather than rounded. The invariant
script works the same rule out independently with Python `Decimal`.

---

## New accounting invariants (`scripts/evenbooks/accounting_invariants.py`)

Each slice adds its own section before the summary (keep-both on rebases):

- **M7-3a**: 1099 summary per vendor equals the sum of its detail rows. The summary equals the seeded cash paid to the
  vendor in the year over mapped accounts, worked out independently from bill payments and expenses. Credit-card and
  voided payments are excluded. Allocations of each bill payment sum exactly to the payment.
- **M7-3b**: marking lines billable leaves the trial balance unchanged. Every `billed` charge links to exactly one
  non-void invoice, and every `unbilled` charge links to none. For each invoice, the sum of linked charges' cost +
  markup equals the sum of its billable lines. Each source's `invoiced_amount` equals the sum of its billed charges'
  `cost_amount`. Voiding the invoice releases the charges. Voiding a billed source is refused.
- **M7-3c**: purchase orders never create `accounts_transactions`, `items_entries` or `inventory_transactions` rows.
  Each line's `received_quantity`/`received_amount` equals the sum of its receipts. A PO is `closed` exactly when
  every line is received or closed (or the PO was closed by hand). Voiding a receiving bill re-opens the PO. The
  receiving bill's GL balances and equals a bill entered without the PO.
- **M7-3d**: trips create no ledger rows. The deduction equals the sum of business miles × rate.
- **M7-3d-c**: a billed trip links to exactly one non-void invoice, and an unbilled trip charge to none; the trip reports
  the same state as its charge. Live worked example: 120 mi × 0.80 → invoice posts A/R and income +96.00, the trip
  refuses edit/delete (`TRIP_BILLED`), and voiding the invoice reverses both and releases the trip.

## Upstream files touched (each gets a note in the commit message)

| Slice | File                                                                                                   | Why                                                                                                         |
| ----- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| all   | `packages/server/src/modules/App/App.module.ts`                                                        | Register `ObVendor1099Module`, `ObBillablesModule`, `ObPurchaseOrdersModule`, `ObMileageModule`             |
| 3b    | `modules/TransactionItemEntry/dto/ItemEntry.dto.ts`, `modules/Expenses/dtos/Expense.dto.ts`            | Optional `billable`, `billableCustomerId` on line DTOs (the validation pipe drops unknown fields, as in A2) |
| 3b    | `modules/TransactionItemEntry/models/ItemEntry.ts`, `modules/Expenses/models/ExpenseCategory.model.ts` | Model attributes for the two new columns                                                                    |
| 3c    | `modules/Bills/dtos/Bill.dto.ts`, `modules/Expenses/dtos/Expense.dto.ts`                               | Optional `id` on edit lines (`EditBillEntryDto`, `EditExpenseCategoryDto`) so receipts follow their entry   |
| 3b/3c | `packages/server/src/i18n/en/audit_log.json`                                                           | Labels for new audit actions (tax ID export, PO close/re-open)                                              |

No change to `constants/metable-options.ts` (the `ob_*` settings groups work without it) and no GL builder change (no
new posting logic; billable and PO receipts post through engine invoices and bills). `shared/sdk-ts/openapi.json` is
regenerated per slice. Use factory controllers with explicit `operationId`s where one class serves several routes.

## Risks and open questions (each with the default we take)

1. **Line ids are not stable.** The engine re-creates bill, expense and invoice lines on every edit, so every link
   (charges, receipts) keys on the line index plus a signature match, and plain engine edits from the classic UI or
   integrations can shift indexes. _Default:_ lock billed or received lines against amount/account/customer changes,
   re-match on `onEdited`, release or remove on a mismatch (never a silent re-point), and cover it with invariants.
2. **Markup/billable income account.** The engine requires an income account on invoice lines, so "offset the original
   expense" cannot be offered without an upstream change. Companies that used that option before migrating will
   see gross revenue instead. _Default:_ income-account mode only, one "Billable Expense Income" account, optional
   separate markup account. Note it in the M1 importer mapping, and revisit with an M1-style scoped exception if a
   design partner needs it.
3. **1099 thresholds and law changes.** The reporting threshold for NEC/MISC payments is set to change from the
   long-standing 600.00 for tax years after 2025. _Default:_ thresholds are data (constants by year, overridable per
   company). A human must check the shipped values against the current IRS instructions before release, and the
   report is labelled as a working aid, not a filing.
4. **Tax ID security.** Tax IDs are sensitive personal data. _Default:_ AES-256-GCM with a new env key
   `TAX_ID_ENCRYPTION_KEY` (documented in `INSTALL.md`, never in git). Without the key, refuse to store full IDs.
   Responses are always masked. Full-ID export is permission-gated and audit-logged.
5. **Connection pool and deadlocks** (A6/B1/B2 gotchas). _Default:_ no outer trx around engine creates, serializing
   locks taken in `*ing` events sorted by id, locking reads for re-checks, and a parallel-request case in every slice's invariants.
6. **`invoiced_amount` precision.** The upstream `DECIMAL(8,2) UNSIGNED` overflows above 999,999.99. _Default:_ widen it in the 3b migration.
7. **Multi-currency.** _Default:_ a charge or PO line can only go onto a document in the same currency. 1099 uses base-currency amounts.
8. **Inventory items.** _Default:_ not billable (3b). PO inventory lines are received on bills only (3c).
9. **Sales tax on billable lines.** _Default:_ added untaxed. The user can set a tax rate on the invoice line after adding it (C2 rules apply).
10. **Overlap with Projects (M7-2).** Projects also bills time and expenses through the same drawer, and upstream
    has dormant `project_ref_*` columns. _Agreed with the Projects (M7-2) team:_ one table (`ob_billable_charges`) and
    one drawer. `source_type` is a plain varchar that includes `time`, and the table carries a nullable indexed
    `project_id`. Whichever slice lands first (M7-3b or M7-2) creates the table and the drawer; the other extends
    them. Nobody revives `project_ref_*`, and client-sent `project_ref_*` stays ignored.
11. **Kilometres.** _Default:_ miles only for v1 (the deduction rules are US-specific). The unit can be added later as a company setting.
12. **Mileage rate values.** _Default:_ no rates are seeded (to avoid stale tax data). The user enters them, and the report refuses to compute without one.
13. **PO email and PDF.** _Default:_ deferred to a follow-up that reuses the invoice PDF and mail pipeline. Print preview comes first.
14. **M7-3c receipts changed outside the `/ob` wrappers (accepted).** Deleting, voiding or editing a bill or expense
    through the plain upstream `/bills` and `/expenses` routes can release its PO receipts and re-open the PO without the
    PO permission. That is the natural reversal of a document the user may already change, delete or void. Adding a
    receipt is always gated: it needs `purchase_order_lines`, which only the `/ob` wrappers accept, with the PO
    permission. One edge remains: a plain edit that keeps a received line (by entry id) but raises its quantity or amount
    raises the receipt with it (receipts follow their line), which can close the PO. Without entry ids a changed line
    loses its receipt instead (see the matching rules in 3c). `/ob` edits that change or remove receipts need
    the PO permission.
