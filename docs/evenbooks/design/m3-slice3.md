# M3 (third slice): Products and services, Vendors, Journal entry, transaction lists, Settings

Milestone 3 in `ROADMAP.md`, after slice 1 (`m3-web-wiring.md`) and slice 2 (`m3-expenses-bills-coa.md`). Same data
seam (`ds()`, `src/data/engine/*`, `mockSource`), wire rules (camelised responses, integer cents, `ApiError`) and
form patterns. No engine changes; engine gaps found on the way are listed at the end.

## How QuickBooks Online behaves (UX_PARITY_SPEC)

- §4.3 Products and services: columns Name, SKU, Type, Sales description, Sales price, Cost, Taxable, Qty on hand,
  Reorder point, Action (**Edit** ▾ Make inactive). Filters Status / Type. Item form: **type chooser first**
  (Inventory / Non-inventory / Service / Bundle), then Name, SKU; Inventory: qty on hand, reorder point, inventory
  asset account; a sales section (enabled by a "sold to customers" checkbox): description, price/rate, income account,
  taxable; a purchasing section (enabled by a "bought from vendors" checkbox): description, cost, expense account,
  preferred vendor.
- §4.2 Vendors: money bar (Overdue, Open bills, Paid last 30 days), columns Vendor/Company, Phone, Email, Open
  balance, Action (**Create bill** or **Make payment** when there is an open balance ▾ Create expense, Write check,
  Make inactive). Detail page: header with balances, **Edit**, **New transaction** ▾, tabs Transaction list and
  Vendor details. Vendor form: name and contact, address, notes, additional info (Account no., terms, opening
  balance, 1099, business ID).
- §3.17 Journal entry: Journal date, Journal no., Location; grid # · Account · Debits · Credits · Description ·
  Name · Class; running totals, save blocked until debits equal credits; Memo. Reverse after save. Moving to a new
  row pre-fills the balancing amount and copies the description down.
- §4.5 All sales: money bar (Overdue, Open invoices, Recently paid), columns Date, Type, No., Customer, Amount,
  Status, Action; filters Type, Status, Date, Customer. §4.6 Expense transactions: Date, Type, No., Payee, Category,
  Total, Action; filters Type (All, Expenses, Bills, Bill payments), Status (Open, Overdue, Paid), Date, Payee.
- §7 Settings: vertical tabs Company / Usage / Sales / Expenses / Payments / Time / Advanced; each section shows
  values read-only and turns into an inline editor (pencil) with Save/Cancel; one section edits at a time.

## Engine mapping (checked live on 2026-12-13 against a fresh company)

| Screen        | Endpoint                                                                                                | Notes                                                                                                                                                                                                                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Products      | `GET /api/items` (+ `inactive_mode=true` for the inactive ones)                                         | Inactive items come only from the second call, as with customers.                                                                                                                                                                                                                                                                |
| Products      | `POST /api/items`, `PUT /api/items/:id`                                                                 | `CommandItemDto`: `name`, `type`, `code`, `sellable`, `sellPrice`, `sellAccountId` (income root), `sellDescription`, `sellTaxRateId`, `purchasable`, `costPrice`, `costAccountId` (expense root), `purchaseDescription`, `inventoryAccountId` (inventory type, inventory items only), `reorderPoint`. Edit re-sends every field. |
| Products      | `PATCH /api/items/:id/inactivate` / `activate`                                                          |                                                                                                                                                                                                                                                                                                                                  |
| Vendors       | `GET /api/vendors` (+ `inactive_mode=true`), `GET /api/vendors/:id`                                     | Open balance = `closingBalance` (includes the opening balance).                                                                                                                                                                                                                                                                  |
| Vendors       | `POST /api/vendors`, `PUT /api/vendors/:id`                                                             | Contact block as customers minus `customerType`; `code` holds QBO's **Account no.**; opening balance + as-of on create only.                                                                                                                                                                                                     |
| Vendors       | `PATCH /api/contacts/:id/inactivate` / `activate`                                                       |                                                                                                                                                                                                                                                                                                                                  |
| Journal entry | `POST/PUT /api/manual-journals[/:id]`, `GET /api/manual-journals[/:id]`                                 | `date`, `journalNumber` (always sent, see gaps), `description` (Memo), `publish: true`, `entries[{index, accountId, debit, credit, note, contactId, trackingCategories}]`. PUT answers `{manualJournal}`.                                                                                                                        |
| Lists         | `GET /api/sale-invoices`, `/api/payments-received`, `/api/expenses`, `/api/bills`, `/api/bill-payments` | Merged client-side into one transaction list (first 1,000 rows of each, as before).                                                                                                                                                                                                                                              |
| Settings      | `GET /api/organization/current`, `PUT /api/organization`                                                | `name`, `industry`, `taxNumber`, `address{address1, address2, city, stateProvince, postalCode, phone}`, `fiscalYear` (lower-case month), `dateFormat` (engine list), `timezone`. Country and home currency are read-only.                                                                                                        |
| Settings      | `GET/PUT /api/settings` `{options:[{group,key,value}]}`                                                 | `organization.accounting_basis`, `sales_invoices.auto_increment/number_prefix/next_number/customer_notes/terms_conditions`, `expenses.preferred_payment_account`, `bill_payments.withdrawal_account`.                                                                                                                            |
| Settings (A4) | `PUT /api/ob/payment-terms/:id` with `isDefault`                                                        | Preferred invoice terms. The PUT needs the whole term; setting one default clears the others.                                                                                                                                                                                                                                    |
| Settings (A2) | `GET/PUT /api/ob/dimensions/settings`                                                                   | Track classes (one per row / one per transaction), Track locations + label.                                                                                                                                                                                                                                                      |

Feature detection as before: A2 (`/api/ob/dimensions/settings`) and A4 (`/api/ob/payment-terms`), 404 = not
installed. Without A2 the journal grid has no Class column, the header no Location, and the Categories settings
section is disabled with a note. Without A4 Preferred invoice terms is disabled with a note.

## Design

- **Products and services** (`/products`): list + a form dialog that opens on the type chooser for a new item.
  Inventory items require an inventory asset account and a COGS/expense account, and are both sold and bought
  (engine rule). Initial quantity on hand, Bundle, Category, Preferred vendor and the image are shown disabled with a
  note (no engine column, or needs an inventory adjustment). Changing the type of an item with transactions is
  refused by the engine and shown as its error. "+ New → Add product/service" and gear → Products and services open it.
- **Vendors** (`/vendors`, `/vendors/$id`): list, money bar from open bills, detail page with Transaction list
  (bills, expenses and bill payments for the vendor) and Vendor details, form sheet. Terms, 1099 tracking, Business
  ID and default expense category have no engine column: shown disabled with a note. Create bill / Write check /
  Create expense / Make payment pass `?vendorId=` to the existing forms.
- **Journal entry** (`/journal-entries/new`, `/journal-entries/$id`): the grid keeps cells as strings (QuickMath)
  and works in integer cents. A row may carry a debit or a credit, not both. Choosing an account on a row with no
  amount fills the amount that balances the entry, and a blank description copies the one above (QBO behaviour).
  Name is required on A/R lines (a customer) and A/P lines (a vendor), mirroring the engine rule. Save is blocked
  until total debits equal total credits and are not zero. **Reverse** (edit mode) opens a new entry with debits and
  credits swapped, dated the first of next month. The title bar has a recent-entries menu (QBO's clock icon) since
  there is no journal list screen in QBO. Journal no. is pre-filled with the next number (highest numeric no. + 1).
- **All sales** (`/sales/all`) and **Expense transactions** (`/expenses`, now including bills and bill payments):
  one pure filter module (`features/transactions/transaction-filters.ts`) for Type, Status, Date and contact
  filters, used by both lists. Rows open the existing forms (invoice, expense, bill); payments received and bill
  payments have no edit form yet, so they open the customer / vendor page.
- **Settings** (`/settings`): Company, Sales, Expenses and Advanced tabs with QBO's section-at-a-time editing.
  Usage, Payments and Time are listed disabled. Every unsupported setting is shown disabled with "Not available
  yet". The default expense and bill payment accounts are used by the Expense and Pay bills forms.

## Money and accounting

No new postings; the engine posts. Journal entry 250.00: Dr Office expenses 250.00 / Cr Bank Account 250.00. Its
reversal: Dr Bank Account 250.00 / Cr Office expenses 250.00, dated the first of the next month. Debits and credits
are summed as integer cents; the engine's `credit_debit_not_equal` stays the backstop.

## Edge cases

- An inactive vendor or item stays selectable on records that already use it (existing pattern).
- Vendor inactivation with an open balance is allowed by the engine; the list shows it under Inactive.
- Settings `PUT /api/settings` with an unknown group answers 500, so the client only sends known keys.

## Engine gaps found (not fixed here)

- `MANUAL_JOURNAL_NO_REQUIRED` is thrown whenever `journalNumber` is empty, even with auto-numbering on
  (`CommandManualJournalValidators.validateJournalNoRequireWhenAutoNotEnabled` ignores the setting, and
  `getNextJournalNumber()` is not awaited). The web form always sends a number.
- `PUT /api/settings` with an unknown group/key answers 500 instead of 400.
- Items have no preferred vendor, bundle type or initial quantity on hand; vendors have no terms, 1099 flag or
  business ID; the organization has no email, website or legal name.

## Test plan

- Vitest: item form → body and validation per type; vendor body; journal grid maths (totals, balancing fill,
  description copy-down, A/R/A/P name rule, reverse); transaction filters; settings mapping.
- Vitest with stubbed `fetch`: item, vendor, journal and settings bodies match the DTOs.
- Playwright against the live stack (fresh company each): `products.spec.ts`, `vendors.spec.ts`,
  `journal-entry.spec.ts`, `transactions.spec.ts`, `settings.spec.ts`, each confirming through the API.
