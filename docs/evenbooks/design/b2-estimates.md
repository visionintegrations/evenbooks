# B2 Estimates: statuses, e-acceptance, conversion fix, progress invoicing

Gap rows: S2 (estimates with e-acceptance and conversion), S3 (progress invoicing), risk 5 in `GAP_ANALYSIS.md`.

## Problem

- The engine has estimate flags (`delivered_at`, `approved_at`, `rejected_at`, `converted_to_invoice_*`) but no
  QuickBooks-style status, no "Accepted by" / "Accepted date", and no way for a customer to accept or decline.
- **Upstream bug:** `POST /sale-invoices` with `from_estimate_id` validates the estimate but never writes the
  conversion. `ConvertSaleEstimate.convertEstimateToInvoice` is registered but never called, so the estimate stays
  open, can be converted again, and the invoice has no link back to it.
- **Upstream bug:** `SaleEstimate.total` subtracts `adjustment`, while the estimate form (and invoices) add it.
- No progress invoicing: nothing links invoice lines to estimate lines, so there is no invoiced-to-date figure.

## QuickBooks Online behaviour (`UX_PARITY_SPEC.md` 3.2, 4.5)

- Estimate status: **Pending, Accepted, Closed, Rejected**, plus **Converted** in the new estimates list.
  Header fields **Accepted by** and **Accepted date**. The row action "Update status" sets the status by hand.
- **Create invoice** from an estimate, in full or (with progress invoicing on) for a **percentage of each line**,
  **custom amounts per line**, or the remaining balance. The estimate shows invoiced-to-date and the remaining
  amount per line, and closes once fully invoiced. The customer can accept an emailed estimate online.

## Status model

Derived, never stored, from the upstream columns plus `ob_estimate_responses`:

| Condition (first match wins)                   | Status      |
| ---------------------------------------------- | ----------- |
| `converted_to_invoice_at` set (fully invoiced) | `converted` |
| `ob_estimate_responses.closed_at` set          | `closed`    |
| `rejected_at` set                              | `rejected`  |
| `approved_at` set                              | `accepted`  |
| otherwise                                      | `pending`   |

`converted` and `closed` both mean "closed" in QuickBooks terms (`is_closed: true`). A partly invoiced estimate
keeps its status and reports `is_partially_invoiced: true`.

## Data model (tenant migration `20261215120000_ob_estimates`)

- `ob_estimate_responses` (one row per estimate, created lazily): `estimate_id` (unique), `accepted_by`,
  `accepted_at`, `declined_by`, `declined_at`, `decline_reason`, `responded_via` (`link` | `manual`),
  `responded_ip`, `closed_at`, `closed_by`.
- `ob_estimate_invoices`: one row per estimate→invoice link: `estimate_id`, `invoice_id`, `kind`
  (`full` | `progress`), `percentage` (null unless created by percentage). Unique (`estimate_id`, `invoice_id`).
- `ob_estimate_invoice_lines`: `estimate_invoice_id`, `estimate_id`, `invoice_id`, `estimate_entry_index`,
  `invoice_entry_index`, `amount` decimal(13,3). Lines are keyed by entry **index** because the engine
  re-creates item entries (new ids) on every edit.
- Acceptance tokens reuse the **system** `payment_links` table (`resource_type = 'SaleEstimate'`,
  `publicity = 'public'`), the same cross-tenant lookup the public invoice link uses. Every invoice link lookup
  already filters `resource_type = 'SaleInvoice'`, so an estimate token can never open an invoice. The token is
  32 random bytes, base64url (256 bits), not a UUID.

## API

Authenticated (`organization-id` + bearer):

| Method | Path                                      | Notes                                                                                  |
| ------ | ----------------------------------------- | -------------------------------------------------------------------------------------- |
| GET    | `/api/ob/estimates/:id/summary`           | status, accepted/declined fields, totals, invoiced-to-date, remaining, lines, invoices |
| PUT    | `/api/ob/estimates/:id/status`            | `{status: pending\|accepted\|rejected\|closed, accepted_by?, accepted_date?}`          |
| POST   | `/api/ob/estimates/:id/acceptance-link`   | `{expiry_date?}` → `{token, url, expires_at}`; rotates (revokes earlier tokens)        |
| DELETE | `/api/ob/estimates/:id/acceptance-link`   | revoke                                                                                 |
| POST   | `/api/ob/estimates/:id/progress-invoices` | create an invoice (below)                                                              |
| GET    | `/api/ob/invoices/:id/source-estimate`    | the estimate an invoice came from (`null` if none) with its linked lines               |

Public (no auth, `@AuthThrottle()` = 30 requests/min per IP by default):

| Method | Path                                      | Notes                                      |
| ------ | ----------------------------------------- | ------------------------------------------ |
| GET    | `/api/ob/public/estimates/:token`         | read-only estimate view for the customer   |
| POST   | `/api/ob/public/estimates/:token/accept`  | `{name}` → records accepted by / date / IP |
| POST   | `/api/ob/public/estimates/:token/decline` | `{name, reason?}`                          |

Progress invoice body: `{mode: percentage|lines|remaining, percentage?, lines?: [{estimate_entry_index, amount}],
invoice_date, due_date, invoice_no?, reference_no?, delivered?, invoice_message?}`.

Errors (400 unless noted): `ESTIMATE_NOT_FOUND` (404), `ESTIMATE_LINK_NOT_FOUND` (404),
`ESTIMATE_LINK_EXPIRED`, `ESTIMATE_ALREADY_RESPONDED`, `ESTIMATE_CLOSED`, `ESTIMATE_REJECTED`,
`ESTIMATE_STATUS_CONVERTED_IS_AUTOMATIC`, `ESTIMATE_HAS_INVOICES`, `PROGRESS_INVOICE_EXCEEDS_REMAINING`,
`PROGRESS_INVOICE_NOTHING_TO_INVOICE`, `PROGRESS_INVOICE_LINE_NOT_FOUND`, `PROGRESS_INVOICE_INVENTORY_PARTIAL`,
`ESTIMATE_HAS_PROGRESS_INVOICES` (full conversion after progress), `ESTIMATE_LINE_BELOW_INVOICED`,
`ESTIMATE_CONVERTED_LINES_LOCKED`, `ESTIMATE_INVALID_ACCEPTED_DATE`, `ESTIMATE_CUSTOMER_LOCKED`,
`ESTIMATE_LINK_INVALID_EXPIRY`, `PROGRESS_INVOICE_STALE` (409),
`INVOICE_CUSTOMER_LOCKED`. Creating an acceptance link for a converted or closed estimate answers `ESTIMATE_CLOSED`.

## Behaviour and accounting

Estimates never post. A progress invoice is an ordinary engine invoice (created through `CreateSaleInvoice`), so it
posts the normal entry: Dr A/R, Cr income per line (Cr sales tax payable when a line has a tax rate).

Worked example: estimate E-1, line 1 = 10 h × 100 = 1,000.00, line 2 = 500.00, total 1,500.00.

1. Progress invoice 40 %: lines 400.00 + 200.00. Dr A/R 600.00 / Cr Income 600.00. Remaining 600.00 + 300.00.
2. Progress invoice by lines: line 1 = 600.00. Dr A/R 600.00 / Cr Income 600.00. Line 1 remaining 0.
3. Progress invoice `remaining`: line 2 = 300.00. Estimate fully invoiced → status `converted`,
   `converted_to_invoice_id` = this invoice. Sum of linked invoices = 1,500.00 = estimate total.

Rules:

- **Line base** = quantity × rate − line discount (pre-tax). Over-invoicing check per line: invoiced-to-date + new
  ≤ base, compared in thousandths. Checked before the create and again inside the invoice transaction with the
  estimate row locked (`FOR UPDATE`), so concurrent progress invoices cannot both pass. The recheck reads the links
  and their lines with `FOR UPDATE` too (a current read of the latest committed rows): the engine's transactions
  run at READ UNCOMMITTED (`UnitOfWork`), where a plain read can see another transaction's uncommitted links, and
  at MySQL's default REPEATABLE READ a plain read can return a snapshot taken before a concurrent invoice
  committed. Every path that locks the estimate and then reads its links (full conversion, sync, invoice edit,
  estimate edit/delete) does the same. Deleting or voiding an invoice locks its estimates (in id order) before it
  deletes the link rows, so every path takes the estimate lock before touching links.
- Percentage mode: each line amount = round(base × p, 2); a line whose rounded amount reaches its remaining
  balance within 0.01 takes the exact remainder.
- A line invoiced whole in one go copies quantity, rate and discount; a partial line becomes quantity 1 at the
  progress amount (same item, account and tax rate). **Partial amounts of inventory items are rejected**
  (quantities would be wrong); invoicing an inventory line whole is allowed.
- Document discount: a percentage discount is copied; an amount discount and the adjustment are prorated by the
  invoiced share of the estimate's line bases, and the invoice that completes the estimate takes the remainder,
  so the invoices sum exactly to the estimate total. The share is computed before the create (for the invoice
  DTO) and recomputed after the estimate lock; the engine builds the invoice before its transaction, so a
  mismatch (another invoice of the estimate committed or was edited meanwhile) fails the create with
  `PROGRESS_INVOICE_STALE` (409) and the caller retries.
- Full conversion (`from_estimate_id` on `POST /sale-invoices`): an `onCreated` subscriber locks the estimate,
  re-checks it is not converted and has no progress invoices, calls the (fixed) `ConvertSaleEstimate`, and writes a
  `full` link. Deleting the invoice unlinks it (upstream) and removes the link row.
- Deleting a progress invoice removes its lines and reopens the estimate if it was converted. Editing a progress
  invoice re-reads its linked line amounts from the edited entries (by index), re-checks over-invoicing and keeps
  the customer. Editing an estimate with invoices keeps the customer and each invoiced line ≥ invoiced-to-date;
  deleting it is blocked (`ESTIMATE_HAS_INVOICES`). Deleting an estimate also revokes its acceptance token.
- **Voiding** (A1): posted invoices cannot be deleted, only voided (`POST /sale-invoices/:id/void`). A voided invoice
  bills nothing, so the void releases its estimate exactly as a delete does: link rows removed, `converted_to_invoice_id`
  cleared, progress status re-synced. Only drafts are still deleted.
- **Editing a fully converted estimate** (`full` link): QuickBooks Online lets you edit a converted estimate's memo,
  but its lines stay tied to the invoice. Evenbooks matches that: free text (memo, terms, descriptions, dates) can
  change, while the line set, each line's item, tax rate and amount, the document discount and the adjustment cannot
  (`ESTIMATE_CONVERTED_LINES_LOCKED`). The alternative, treating every line as invoiced at its base, would still
  allow raising a line above what the invoice billed. Void (or, for a draft, delete) the invoice to reopen the
  estimate for line changes.
- Accepting (link or manual) sets `approved_at` (and `delivered_at` if missing) and clears `rejected_at`; declining
  sets `rejected_at`. A link response is one-shot (`ESTIMATE_ALREADY_RESPONDED`); closed/converted estimates
  cannot be accepted. Tenants built before this migration skip the link writes (table check) instead of failing.
- Acceptance-link expiry: `expiry_date` must be 1 to 365 days from today (`ESTIMATE_LINK_INVALID_EXPIRY`); the
  default is 30 days. The link expires at the end of that day.
- `responded_ip` is Express's `req.ip`: the socket address unless the operator sets Express `trust proxy`, in
  which case it is taken from `X-Forwarded-For`. Without `trust proxy` the header is ignored, so a client cannot
  spoof it; behind a reverse proxy the recorded address is the proxy's until `trust proxy` is configured.

## Edge cases

Expired or revoked token (404 / `ESTIMATE_LINK_EXPIRED`); token guessing (256-bit token + throttle); declined
estimate then progress invoiced (allowed, as QuickBooks does: invoicing implies acceptance is not enforced);
rounding at 33.33 % × 3 (leaves 0.01, use `remaining`); estimate in a foreign currency (invoice takes the
customer's currency like any invoice).

## Test plan

- Unit: status derivation, percentage/lines/remaining computation, rounding and remainder, over-invoicing,
  discount/adjustment proration, token generation.
- Server Jest e2e `test/ob-estimates.e2e-spec.ts`: full conversion marks converted and links both ways; second
  conversion rejected; manual status; acceptance link accept/decline/one-shot; progress 40 % → lines → remaining
  closes the estimate; over-invoice rejected; deleting a progress invoice reopens it.
- Invariant `estimate_progress_invoicing` in `accounting_invariants.py`: progress invoices sum to the estimate total,
  estimate converted, over-invoice rejected, each invoice's GL balances; parallel `remaining` requests create
  exactly one invoice and never invoice more than the estimate total.

## Upstream files touched

- `modules/SaleEstimates/commands/ConvetSaleEstimate.service.ts`: read inside the caller's transaction and emit a
  real payload.
- `modules/SaleEstimates/models/SaleEstimate.ts`: `total` adds the adjustment (matches the form and invoices).
- `modules/App/App.module.ts`: register `ObEstimatesModule`.
