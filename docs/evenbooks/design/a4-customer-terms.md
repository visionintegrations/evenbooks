# A4 Customers: payment terms, sub-customers, tax exemption, credit limit

Workstream A4 [S1] in `ROADMAP.md`. Gap row S1 (and the "terms-driven due date" part of S5) in `GAP_ANALYSIS.md`.

## Problem

The engine's customer has names, addresses, notes, opening balance and currency only. It has no payment terms,
so every invoice needs a hand-typed due date. It also has no parent/sub-customer (job) hierarchy, no tax-exempt
flag and no credit limit. (`terms_conditions` on invoices is free text, not payment terms.)

## How QuickBooks Online behaves (UX_PARITY_SPEC §3 "Defaults", §3.1, §4.1, glossary)

- **Terms list** (Settings → All lists → Terms): name plus either "due in fixed number of days" or "due by certain
  day of month" (with "due the next month if issued within N days of due date"). Starter terms: Due on receipt,
  Net 15, Net 30, Net 60. Terms are made inactive rather than deleted once used.
- **Terms → due date**: picking a customer fills terms (customer terms, else the company's preferred invoice
  terms). Due date = invoice date + term days. Editing the due date by hand is allowed.
- **Sub-customer**: "Is a sub-customer" + parent + "Bill parent customer / Bill this customer". Reports (Customer
  Balance Summary, A/R Aging Summary) list sub-customers indented under the parent with a parent total row.
  Up to four levels below the top-level customer. A sub-customer uses its parent's currency.
- **Tax exempt** + reason (QBO's fixed list: government, charity, resale, …) + exemption details.
- **Credit limit**: QuickBooks Online has no credit limit field; QuickBooks Desktop has one and only **warns**
  when a transaction takes the customer over it. Evenbooks follows that: warning only, never a block.

## Data model (tenant migration `20261213130000_ob_customer_terms.ts`)

- `ob_payment_terms`: `id`, `name` (unique), `type` (`days` | `day_of_month`), `due_days`, `day_of_month`,
  `due_next_month_within_days`, `active`, `is_default` (company preferred invoice terms, at most one), timestamps.
  Seeded with Due on receipt (0), Net 15, Net 30, Net 60. No company default is seeded.
- `ob_customer_profiles` (1:1 with `contacts`, cascade delete): `customer_id` PK, `payment_term_id`,
  `parent_customer_id`, `bill_with_parent`, `tax_exempt`, `tax_exempt_reason`, `tax_exemption_details`,
  `credit_limit` DECIMAL(13,3) nullable, timestamps.
- `sales_invoices.payment_term_id` nullable FK → `ob_payment_terms` (the terms used on that invoice).

A side table keeps the upstream `contacts` table and customer DTOs untouched.

## API (module `modules/ob/Customers`)

| Method         | Path                                                                          | Notes                                                                                                             |
| -------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| GET/POST       | `/ob/payment-terms`                                                           | list (`?active=true`) / create                                                                                    |
| GET/PUT/DELETE | `/ob/payment-terms/:id`                                                       | delete → `PAYMENT_TERM_IN_USE` if a customer or invoice uses it (make inactive instead)                           |
| GET            | `/ob/payment-terms/:id/due-date?date=`                                        | preview the due date a term gives                                                                                 |
| GET/PUT        | `/ob/customers/:id/profile`                                                   | terms, parent, bill-with-parent, tax exemption, credit limit; GET adds `sub_customer_ids`, `depth`, open balances |
| GET            | `/ob/customers/:id/credit-check?amount=`                                      | warnings (never blocks) for the customer and every ancestor with a limit                                          |
| GET            | `/ob/reports/customer-balance-summary?asDate=`                                | balances (A/R ledger) nested parent → sub-customers with roll-up totals                                           |
| GET            | `/ob/reports/receivable-aging-summary?asDate=&agingDaysBefore=&agingPeriods=` | engine aging buckets per customer, nested with roll-up totals                                                     |

`POST/PUT /sale-invoices` gain optional `payment_term_id` (a number sets it, `null` clears it, omitted keeps
it) and `due_date` becomes optional. The invoice's term is the one sent; else on edit the term already on the
invoice; else on create the customer's active term, then the active company default. A newly chosen term must
be active. Without `due_date`, create computes it from the term (no term: the invoice date). An edit keeps the
existing due date unless the invoice date or the term changed, and only then recomputes. An explicit
`due_date` always wins. On create it then stores only a term the client sent, because an inferred term did not
drive the date. On edit the invoice keeps its term, like QuickBooks' Terms field. If a tenant has not run the
migration, the subscriber falls back to engine behaviour and refuses an explicit term
(`PAYMENT_TERMS_UNAVAILABLE`); `database_migration` now runs from the Evenbooks image.

Errors: `PAYMENT_TERM_NOT_FOUND`, `PAYMENT_TERM_NAME_EXISTS`, `PAYMENT_TERM_IN_USE`, `PAYMENT_TERM_INVALID`,
`PARENT_CUSTOMER_NOT_FOUND`, `PARENT_CUSTOMER_SELF`, `PARENT_CUSTOMER_CYCLE`, `SUB_CUSTOMER_DEPTH_EXCEEDED`,
`SUB_CUSTOMER_CURRENCY_MISMATCH`, `TAX_EXEMPT_REASON_REQUIRED`, `CUSTOMER_HAS_SUB_CUSTOMERS` (delete).

## Accounting entries

None new. Terms only set `due_date` (affects aging, not the ledger). Sub-customer roll-up is presentation: every
invoice still debits A/R with the sub-customer as contact. Example: Parent P, sub-customer J. Invoice J 500.00:
Dr A/R (contact J) 500.00 / Cr Sales 500.00. Customer balance summary shows J 500.00, "Total P" 500.00, and the
report grand total 500.00 (each balance is counted once), which equals the A/R account balance.

## Edge cases

- Day-of-month terms: day clamped to month length (31 → Feb 28/29); if the invoice date is within
  `due_next_month_within_days` of this month's due day, or past it, it rolls to next month.
- Reparenting that would create a cycle or exceed four sub-levels is rejected. Changing a parent's currency is not
  guarded (engine forbids currency edits once transactions exist).
- Deleting a customer that has sub-customers is rejected; deleting a sub-customer removes its profile.
- Credit check uses open (delivered, unpaid) invoices in the customer's currency, sub-customers included.

## Test plan

- Jest: term due-date maths (days, day-of-month, clamping, roll-over); due-date resolution order; hierarchy
  validation (self, cycle, depth, currency); credit-check warnings; roll-up tree totals.
- Invariants (`# --- A4 ---`): invoice without due date gets customer Net 30; explicit due date wins; the
  roll-up grand total equals the engine's A/R aging total; parent total = own + sub-customers; credit check warns
  but the over-limit invoice still posts; trial balance still balances.
- Live curl against the stack for each endpoint and error.

## Upstream files touched

`App/App.module.ts` (register module), `SaleInvoices/dtos/SaleInvoice.dto.ts` (`dueDate` optional,
`paymentTermId`), `SaleInvoices/commands/CommandSaleInvoiceDTOTransformer.service.ts` (emit one event before the
DTO is mapped), `common/events/events.ts` (event name).

## Known gaps

- Payment from a parent applied to a "bill with parent" sub-customer's invoices (engine payments are per customer).
- Tax-exempt customers are not stripped of tax server-side; the flag is exposed for the invoice form to default
  "no tax" (QBO's manual sales-tax behaviour).
- Vendor terms (P1) can reuse `ob_payment_terms` later; bills are untouched here.
