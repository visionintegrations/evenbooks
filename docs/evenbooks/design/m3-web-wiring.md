# M3 (first slice): wire the web screens to the engine

Milestone 3 in `ROADMAP.md`: Invoices, Customers and Receive payment in `packages/web` read and write the real
engine instead of the Phase 1 fixtures.

## Problem

The Phase 1 screens read `src/mocks/api.ts`. A signed-in user (session `mode: 'api'`) still sees invented data and
nothing they save reaches the ledger.

## How QuickBooks Online behaves (UX_PARITY_SPEC)

- §3.1 Invoice: customer fills email, billing address and **terms**; terms set the due date, which stays editable.
  A saved invoice posts to A/R at once (there is no draft step in the classic form).
- §3.4 Receive payment: customer, amount received, date, reference no., deposit to (default Undeposited Funds),
  outstanding invoices grid. Amount received auto-applies to the oldest invoices; ticking a row fills its open
  balance; any amount left over stays as a credit ("Amount to credit").
- §4.1 Customers: list with money bar, detail page (header + Transaction list + Customer details), customer form
  with sub-customer, terms, tax exempt + reason, credit limit (Desktop-style warning, see A4 note).
- §4.5 Invoices list: Date, No., Customer, Amount, Status (Overdue n days / Due in n days / Partially paid / Paid).

## Design

- **One data-source seam.** `src/data/source.ts` defines `DataSource`; `mockSource` (the Phase 1 mocks, now
  covering the new calls) serves demo sessions and `engineSource` (`src/data/engine/*`) serves API sessions.
  `data/queries.ts` and the screen mutations call `ds()`, which picks by session mode at call time. The query
  cache is cleared whenever the session changes. Screens only see the domain types in `src/data/types.ts`.
- **Wire format.** Responses are camelised (`lib/api/normalize.ts`) and money converted to integer cents with
  string-based half-away-from-zero rounding (never `x * 100`). Bodies are sent camelCase (the engine's
  interceptor accepts both).
- **Errors.** `lib/api/errors.ts` turns both engine error shapes (`{errors:[{type}]}` service errors and
  class-validator `{message:[{property,constraints}]}`) into an `ApiError` with a user message and per-field
  messages, which the forms show under the field (react-hook-form `setError`) or in a form-level alert.
- **Terms (A4).** `GET /api/ob/payment-terms` is feature-detected. Only a 404 means "A4 not installed" (cached).
  A 5xx means "unavailable" (not cached): profile fields are hidden behind a notice and never written, the
  detail page shows "Profile details are unavailable", and terms fall back to the built-in list for display
  only. With A4 the form sends `paymentTermId` (the customer's or company's terms or the user's choice, else
  `null`; never an invented Net 30) and an explicit `dueDate`; the client computes the date with the same rule as the engine
  (`lib/terms.ts` mirrors `computeTermDueDate`), and an explicit due date always wins server-side. Without A4 the
  built-in Due on receipt / Net 15 / 30 / 60 list drives the date client-side and no term is sent. Customer
  profile fields (terms, parent, bill-with-parent, tax exempt, credit limit) are saved with
  `PUT /api/ob/customers/:id/profile` after the customer itself, whenever the form showed them (decided by the
  form, not a fresh probe). If that PUT fails the form stays open with the error and no success toast.
- **Invoice mapping.** Lines → `entries` (`itemId`, `quantity`, `rate`, `description`, `taxRateId` when the line is
  taxable and a rate is chosen). Discount → `discount` + `discountType` (`percentage` | `amount`). P.O. number →
  `referenceNo`; Message on invoice → `invoiceMessage`; `delivered: true` (QBO posts on save). A blank Invoice no.
  lets the engine auto-number. Fields the engine has no column for (Tags, Sales rep, Cc/Bcc, Message on
  statement) are hidden for API sessions rather than silently dropped.
- **Payments.** `GET /api/sale-invoices/receivable?customer_id=` lists open invoices; `POST /api/payments-received`
  with `entries[{invoiceId, paymentAmount}]` and `amount` = amount received (an unapplied remainder stays as
  customer credit, which the engine already supports). Deposit-to choices are the cash and bank accounts,
  defaulting to Undeposited Funds.

## Accounting entries

No new entries; the engine posts them. Invoice 1,700.00: Dr A/R (customer) 1,700.00 / Cr Sales 1,700.00. Payment
300.00 received, 50.00 applied: Dr Undeposited Funds 300.00 / Cr A/R 300.00 (customer A/R falls by 300.00: 50.00
against the invoice, 250.00 unapplied credit).

## Edge cases

- Invoice preview totals use the QuickBooks order (discount before tax); the engine taxes pre-discount amounts
  (KNOWN_ISSUES). With both a discount and a non-zero tax rate the form warns that the saved total may differ;
  saved invoices always display the engine's figures.
- Creating a customer then failing the profile PUT leaves the customer saved; the sheet stays open in edit mode with
  the field error.
- Customers list: the engine returns active and inactive customers in separate queries; both are fetched for
  "All". Overdue amounts come from open invoices (one list call, page size 1000). When the engine reports more
  rows than that, the list pages show "Showing the first 1,000 …".
- Editing an invoice whose lines use different tax rates collapses them to one invoice-level rate (the form has
  one tax selector). Documented gap until per-line tax lands.

## Extension points (not built here)

- Void (A1): the invoice footer "More" menu has a disabled Void item to wire to the void endpoint.
- Class / Location (A2): `buildInvoicePayload` takes the form values; add the fields there and in the grid.
- Deposits (A5): Receive payment's Deposit to already uses an account list; the Bank deposit screen comes later.

## Test plan

- Vitest, pure: normaliser and cents conversion; error parsing; term due-date maths (days, day-of-month,
  clamping, roll-over); invoice payload builder and response → form mapping; invoice status labels; payment
  allocation (oldest first, tick fills open balance, amount to credit); customer form schema.
- Vitest with a stubbed `fetch`: engine source calls the right paths with camelCase bodies and normalises
  snake_case responses; A4 404 fallback.
- Live: sign up a throwaway user on the shared stack, create a customer, invoice and payment through the dev server
  (Playwright), and confirm with the API.
