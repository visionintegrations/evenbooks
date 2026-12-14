# M3: estimates, acceptance page, progress invoicing, delayed charges/credits and statements (web)

Milestone 3 web screens for the B2 (`b2-estimates.md`) and B3 (`b3-delayed-charges-statements.md`) engine modules. Same
patterns as `m3-web-wiring.md` and `m3-expenses-bills-coa.md`: the same `ds()` seam, camelised responses, integer cents, `ApiError`. Detect features: if the endpoint
returns 404, the module is absent, so hide the menu items.

## Screens and API calls (all /api/ob/... unless marked upstream)

- **Estimates list** `/estimates`: upstream `GET /api/sale-estimates` + status (engine gap 1). Columns: Date, No., Customer, Amount, Status, Expiration. Row action Create invoice ▾ Send, Copy, Delete, Update status.
- **Estimate form** `/estimates/new|$id`: upstream POST/PUT /api/sale-estimates. Field order follows UX_PARITY_SPEC §3.2: Customer, Email, status under the title, Billing address, Estimate date, Expiration date, Accepted by, Accepted date, Estimate no; invoice grid; then Message displayed on estimate, Memo. Also `GET estimates/:id/summary`, `PUT estimates/:id/status {status, acceptedBy?, acceptedDate?}` (never offer Converted).
- **Accept link dialog**: `POST estimates/:id/acceptance-link {expiryDate?}` → `{token,url,expiresAt}`, `DELETE` to revoke. Warn that rotating invalidates the old link.
- **Full convert**: `/invoices/new?fromEstimate=:id` prefilled, then POST sale-invoices with `fromEstimateId`. The invoice shows a "Created from estimate E-n" banner via `GET invoices/:id/source-estimate`.
- **Progress dialog** "Create invoice": three modes (remaining / same percentage on every line / an amount per line); grid columns Description, Estimate amount, Invoiced to date, Remaining, Amount to invoice; `POST estimates/:id/progress-invoices`. Cap each line at remaining on the client; mirror the rounding rule round(base×p,2), and a line within 0.01 of its remainder takes the exact remainder.
- **Public page** `/estimate/$token` under rootRoute, no auth, its own `publicRequest()` (plain fetch with no auth header, no sign-out on 401). Calls `GET public/estimates/:token`, `POST .../accept {name}`, `.../decline {name, reason?}`. States: loading, 404 not found/revoked, 410 expired, already responded, 429, name required.
- **Delayed charge/credit** `/delayed-charges|delayed-credits/new|$id`: CRUD `delayed-transactions`. Fields: Customer, date, No.; grid; Memo, Total. Save and new ▾ Save and close. Read-only once closed.
- **Invoice "Add to invoice" drawer**: `GET delayed-transactions?customer_id=&status=open`. Picked lines show read-only (credits negative) and are NOT sent as entries. Save via `POST/PUT /api/ob/sale-invoices` with `delayedTransactionIds`, only when ids are picked.
- **Statements** `/statements/new`: field order Statement type, Statement date, Customer balance status, Start/End (only for balance-forward and transaction types), Apply; grid of checkbox, Recipients, Email, Balance; Print or Preview (one PDF per customer, cap 20), Save and close. Calls `GET statements/recipients?...`, `GET customers/:id/statement[/pdf]`, `POST statements`. Customer detail gets a Statements tab (`GET statements?customer_id=`, `GET statements/:id/pdf`).
- Add `requestBlob()` to http.ts for PDFs. A 503 from PDF shows "PDF service unavailable".
- Nav: Estimates no longer planned. +New gains Estimate, Delayed charge, Delayed credit, Statement. Customer row gains Create estimate/charge/statement.

## Engine gaps (add to the web PR as small ob endpoints)

1. Estimate statuses for the list: `GET /ob/estimates/statuses?ids=` (or a list endpoint).
2. `GET /ob/estimates/:id/acceptance-link` returning the current link `{url, expiresAt}|null`, so Copy doesn't rotate.
3. A `delayed-transactions?invoice_id=` filter.
   Deferred: accept link in the upstream estimate email; statement email/batch send; multi-customer PDF; tax/class/location on delayed lines.
   Deploy doc: `app.baseUrl` must point at the @evenbooks/web origin for /estimate/:token.

## Tests

Vitest pure modules: estimate-status, progress-invoice rounding/caps/body, delayed-lines signs/totals, statement-form, error-code map. engine.test.ts wire shapes, including that public calls send no auth header. Component tests: progress dialog, public page states, drawer, statement form. Live Playwright: accept a link signed out; progress 40% → lines → remaining → Converted, plus an over-invoice rejected; revoke/expired; delayed charge + credit on an invoice close and then reopen when the invoice is deleted; a statement ties to Customer Balance Summary; invariants.

## Implementation decisions

- **Own seam, `sds()`** (`src/data/sales-docs.ts`) beside `ds()`. The sample data does not model estimates, delayed
  transactions or statements, so sample sessions report the three modules as not installed (menus and tabs hide) and
  any direct call fails with a clear message. Signed-in sessions use `data/engine/sales-docs.ts`.
- **Feature detection**: one probe per module; a 404 means the module is absent. Probes reset with the other
  capabilities when the session changes. +New items and customer row actions carry a `requires` flag.
- **Estimate Memo** is internal: it is stored in `ob_estimate_memos` through `GET|PUT ob/estimates/:id/memo`, never
  in the engine's `note` or `terms_conditions` (both print on the PDF). "Message displayed on estimate" maps to
  `note`. The public acceptance view returns an explicit allowlist of customer-facing fields (`publicEstimateView`).
- **Email is hidden** on the estimate form: sending estimates by email is out of scope, and the acceptance link is
  shared from the list instead.
- **Copy never rotates the link**: the dialog reads the current link (engine gap 2) and only "Create a new link"
  rotates it, after a confirm. Reading the live link needs estimate **Edit**, because the token is a credential.
- **Progress dialog** mirrors the engine's rounding and caps on the client so the preview total matches; the engine
  stays the authority (an over-invoice is rejected server-side, which the e2e checks through the API).
- **Delayed lines on an invoice** are shown read-only (credits negative) and sent only as `delayedTransactionIds`
  through `/api/ob/sale-invoices`; that route is used only when something is picked, so plain invoices keep the
  upstream route.
- **Known gap**: the `/api/ob/sale-invoices` response has no invoice number, so the save toast after adding delayed
  lines can show a blank number. Follow-up: return `invoice_no` from that endpoint.

## Out of scope

Estimate email, copy to PO, request deposit, billable time, batch statements, templates, void UI.
