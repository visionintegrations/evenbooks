# M7 Customer portal and online payments

Roadmap: Milestone 7, "Customer portal and online payments [S11, P0]". Gap rows S11 (portal) and S12 (online
payments) in `GAP_ANALYSIS.md`. BUILD_PROMPT: "Customer portal: view, pay, download and accept estimates" and
"Online payments ... payment links and pay-now buttons on invoice emails".

## Decisions (recorded 2026-12-13, before M7a)

- **Q1 tokens**: store share tokens raw in `payment_links.link_id`, as B2 does. A `KNOWN_ISSUES.md` bullet tracks
  revisiting this (hash at rest) in the M8 security review.
- **Q2 currency**: base currency only. Online pay on a foreign-currency invoice is refused with
  `PORTAL_CURRENCY_UNSUPPORTED` (R9).
- **Q3 refunds of deposited payments** and **Q5 multi-invoice checkout**: out of scope for M7a.
- **Q4 public pages**: out of scope for M7a (M7b). M7a ships the public JSON API and the test checkout API only.
- **Q6 webhook actor**: payments created by a webhook run as the organization's first active user (the owner who
  created the company), the same mechanism the upstream Stripe webhook subscriber uses. The intent row
  (`ob_payment_intents.payment_received_id`) marks the payment as an online payment, and the payment's reference
  reads `Online payment <ref>`, so the audit trail shows the source.

M7a implements only the M7a section below. Implementation notes (M7a as built):

- `ob_payment_routes` also stores the intent's `public_ref` (unique), so the public return-page status route finds
  its tenant without a token.
- The test checkout API is `GET /api/ob/payments/test-checkout/:providerRef` plus `POST .../approve` (optional
  `amount` for a different amount) and `POST .../decline` (`@PublicRoute() @AuthThrottle()`, 404 unless the test
  provider is on). The approve/decline response includes the signed delivery (body + `x-ob-test-signature`), so
  tests and the invariant script can replay it.
- Concurrent deliveries of one checkout are serialized in-process (per provider reference) before the database
  claim, so they do not starve the 7-connection tenant pool; the claim row and intent lock remain the guarantee.
- Web in M7a: only the `/pay/test/:providerRef` page. The Settings -> Payments page, the invoice form toggles and
  the Payment Received badge moved to M7b (the API for them is in place).

## Problem

A customer who gets an Evenbooks invoice must be able to open it from a link, download the PDF, pay it online,
see their other open invoices, accept an estimate and download a statement, all without an account. Each online
payment must land in the books as an ordinary, balanced Payment Received, exactly once.

## What exists today

| Piece                                                                                                                                                                                                                                                                                                                                    | Where                                                                                                                                                      | Reuse?                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| System table `payment_links` (`linkId`, `resourceType`, `resourceId`, `tenantId`, `publicity`, `expiryAt`)                                                                                                                                                                                                                               | `modules/PaymentLinks/models/PaymentLink.ts`; system migration `20240915070439` (`linkId` is a plain string, **no index**)                                 | Yes: one token store for every public resource, as B2 does                                                                                     |
| Upstream invoice share link: `uuidv4` token, `resourceType 'SaleInvoice'`                                                                                                                                                                                                                                                                | `SaleInvoices/commands/GenerateInvoicePaymentLink.service.ts`                                                                                              | No (122-bit UUID, upstream public routes and Stripe checkout read it)                                                                          |
| Upstream public routes `/payment-links/:id/invoice`, `/invoice/pdf`, `/stripe_checkout_session` (`@PublicRoute`, no throttle)                                                                                                                                                                                                            | `PaymentLinks/PaymentLinks.controller.ts`                                                                                                                  | Left alone (classic UI only)                                                                                                                   |
| Upstream portal page `/payment/:linkId`                                                                                                                                                                                                                                                                                                  | `packages/webapp/src/containers/PaymentPortal/`                                                                                                            | No (classic UI, removed at 1.0)                                                                                                                |
| Stripe Connect: OAuth/account links, `payment_integrations`, `transactions_payment_methods`, checkout session, webhook `/webhooks/stripe` verified with `constructEvent`                                                                                                                                                                 | `modules/StripePayment/`, `PaymentServices/`                                                                                                               | The Stripe adapter wraps `StripePaymentService.stripe` and the env config; Connect onboarding is not used                                      |
| Webhook → Payment Received into "Stripe Clearing" (`slug stripe-clearing`, other current asset), idempotent via `stripe_invoice_payment_receipts` claim (unique insert, `ER_DUP_ENTRY` = duplicate)                                                                                                                                      | `StripePayment/CreatePaymentReceivedStripePayment.ts`, `repositories/StripeInvoicePaymentReceipt.repository.ts` (Evenbooks added the table in `04ffba545`) | Copy the claim pattern; not the posting (float `total * 100`, always full amount, no balance check)                                            |
| Invoice email "View invoice" button uses a fresh upstream link on every send                                                                                                                                                                                                                                                             | `SaleInvoices/commands/SendInvoiceInvoiceMailCommon.service.ts:74-88`                                                                                      | Needs a one-line seam (see upstream files)                                                                                                     |
| B2 public estimate e-acceptance: 256-bit `randomBytes(32).base64url` token in `payment_links` with `resourceType 'SaleEstimate'`, rotate-on-create, revoke, `resolveToken()` sets CLS `organizationId` from the link's tenant, `ObPublicEstimatesController` = `@PublicRoute() @AuthThrottle()` (30/min/IP), 404 not found / 410 expired | `modules/ob/Estimates/EstimateStatus.service.ts:215-312`, `Estimates.controller.ts:140-190`, `Estimates.utils.ts:291`                                      | **Yes, the pattern for every portal token.** The server URL is `${BASE_URL}/estimate/:token`, but **no web page exists yet** in `packages/web` |
| B3 statements + PDF per customer                                                                                                                                                                                                                                                                                                         | `modules/ob/Statements/` (`GET /ob/customers/:id/statement/pdf`)                                                                                           | Yes, called from the portal                                                                                                                    |
| A5 Undeposited Funds ("Payments to deposit"), bank deposit with negative "fee" lines, unapplied payment = customer credit                                                                                                                                                                                                                | `modules/ob/BankDeposits/`                                                                                                                                 | Yes: default deposit account and payout grouping                                                                                               |
| A1 void with reversing GL rows; closing date                                                                                                                                                                                                                                                                                             | `modules/ob/Void`, `BooksClosing`                                                                                                                          | Yes: refunds void, never delete                                                                                                                |
| C1 provider seam (`BankFeedProvider`, enabled only with env keys)                                                                                                                                                                                                                                                                        | `modules/ob/BankFeed`                                                                                                                                      | Same shape for `PaymentProvider`                                                                                                               |
| B1 deposits/retainers                                                                                                                                                                                                                                                                                                                    | not built                                                                                                                                                  | Portal shows a deposit request once B1 lands (out of scope)                                                                                    |

`main.ts` already sets `rawBody: true`, so webhook signatures can be checked against the raw bytes.

## Key decisions

1. **Provider-neutral port.** `PaymentProvider` (in `modules/ob/Payments/providers/`):
   `id`, `label`, `methods(): ('card' | 'bank')[]`, `isEnabled(): boolean`,
   `createCheckout({intentRef, amountMinor, currency, methods, description, returnUrl, cancelUrl, metadata})
→ {providerRef, redirectUrl, expiresAt}`, `cancelCheckout(providerRef)`,
   `verifyWebhook(rawBody, headers) → ProviderEvent` (throws on bad signature),
   `refund({providerRef, amountMinor}) → {providerRefundId, status}` (M7c).
   `ProviderEvent = {eventId, type: 'payment.succeeded' | 'payment.failed' | 'checkout.expired' | 'refund.succeeded',
providerRef, amountMinor, currency, paidAt, feeMinor?, method?}`. Everything after `verifyWebhook` is provider-free.
2. **Test provider ships first and is the only one in e2e and dev.** `test`: enabled when `OB_PAYMENTS_TEST_PROVIDER=true`
   (default on in dev/test compose, **refused at boot when `NODE_ENV=production`** unless also
   `OB_PAYMENTS_TEST_PROVIDER_ALLOW_PROD=true`, which is for the demo only). Its checkout is our own page
   `/pay/test/:providerRef` with **Approve**, **Decline**, **Approve partial amount** buttons. Approving makes the
   server sign an event with HMAC-SHA256 (`OB_PAYMENTS_TEST_WEBHOOK_SECRET`, random per boot if unset) and deliver
   it to the normal webhook route, so tests exercise the real verify → post path. Tests can also post their own
   signed events (duplicates, out-of-order, bad signatures).
3. **Stripe adapter (M7c) is off unless keys are set.** It reuses the upstream env names
   (`STRIPE_PAYMENT_SECRET_KEY`, `STRIPE_PAYMENT_WEBHOOKS_SECRET`) and the upstream client; no Connect onboarding,
   one operator account per install. Its checkout metadata carries `ob_intent_ref` and **no** `saleInvoiceId`, so the
   upstream `checkout.session.completed` subscriber returns early and cannot double-post. No keys in the repo;
   sandbox keys are a needs-a-human item. CI never calls Stripe.
4. **A received online payment is an engine Payment Received**, created through `CreatePaymentReceivedService`
   (so the engine posts Dr deposit account / Cr A/R and updates `payment_amount` on the invoice). Reference
   `Online payment <short ref>`, payment method = card or bank transfer.
5. **Deposit account default = Undeposited Funds** (A5, "Payments to deposit"). The provider payout is then one A5
   bank deposit grouping those payments, with a negative line to a fee expense account (A5 already supports it).
   This is the familiar flow for non-native processors and keeps A5's "UF balance = undeposited payments" rule
   true. An operator may instead choose a clearing account (other current asset); only then can fees be posted
   automatically (M7c). The upstream "Stripe Clearing" account is not reused: its name is provider-specific.
6. **Tokens follow B2 exactly**: 256-bit base64url, stored in `payment_links`, new resource types
   `ObInvoice` (one invoice) and `ObCustomerPortal` (a customer's portal). Upstream lookups filter
   `resourceType = 'SaleInvoice'`, so these tokens can never reach the upstream routes or upstream Stripe checkout.
   Every public request resolves the token, switches CLS to the link's tenant, and then filters every query by the
   link's `customer_id` (portal) or `invoice_id` (invoice link). A shared `resolvePublicToken(token, types[])` helper
   is extracted into `modules/ob/Portal/` and B2 calls it too (Evenbooks-owned refactor).
7. **Idempotency at three levels**: unique `(provider, provider_event_id)` claim row inserted in the same transaction
   as the Payment Received (upstream claim pattern); the intent row is locked `FOR UPDATE` and a `succeeded` intent is
   never posted twice even if the provider sends two different event ids; unique `payment_received_id` on the intent.
8. **Money**: amounts are DECIMAL(13,3) in the DB and integer minor units at the provider boundary, converted with
   the existing `toMilli`/`fromMilli` helpers and a currency exponent table (JPY 0, KWD 3). No floats.

## Accounting rules

Worked example (base currency USD, deposit account = Undeposited Funds):

1. Invoice INV-1001, 500.00, Dr A/R 500.00 / Cr Income 500.00.
2. Customer pays 200.00 online (partial allowed). Event `payment.succeeded` 20000 minor →
   Payment Received PR-1, Dr Undeposited Funds 200.00 / Cr A/R 200.00, applied 200.00 to INV-1001. Balance 300.00.
3. Same event re-delivered → claim fails → 200 OK, nothing posted.
4. Customer pays 300.00 → PR-2, invoice paid.
5. Payout of 485.50 (fees 14.50) → user records an A5 bank deposit: PR-1 + PR-2 (500.00) + line Bank charges −14.50.
   Dr Checking 485.50, Dr Bank charges 14.50 / Cr Undeposited Funds 500.00.

Rules (each gets a unit test before code and an invariant check):

- **R1 balanced**: each online payment creates exactly one Payment Received whose GL lines balance.
- **R2 amount cap at intent**: `0 < amount ≤ open balance`; with partial payments off, `amount = open balance`.
  Errors `PORTAL_AMOUNT_INVALID`, `PORTAL_AMOUNT_EXCEEDS_BALANCE`, `PORTAL_PARTIAL_NOT_ALLOWED`.
- **R3 overpayment at settlement**: when the event arrives, applied = min(received, invoice balance now). The excess
  stays on the same Payment Received as unapplied customer credit (A5 behaviour: Cr A/R full amount), and the intent
  is flagged `needs_review` with reason `overpaid` (two tabs paying, or invoice edited/paid meanwhile).
  If the invoice was voided or is fully paid, the whole amount is unapplied credit, flagged.
- **R4 amount mismatch**: event amount or currency ≠ intent → post what was actually received (R3 applies), flag
  `amount_mismatch`. Never post a currency other than the invoice's.
- **R5 idempotent**: duplicate or replayed events post nothing; concurrent deliveries of one event create one payment
  (unique claim + intent lock).
- **R6 never hard-deleted**: intents, events and payments are kept. A full refund voids the Payment Received (A1
  reversing rows, invoice reopens). A deposited payment cannot be voided (A5 guard): the refund is recorded as
  `needs_review` and the user handles it (open question Q3).
- **R7 failure posts nothing**: `payment.failed` / `checkout.expired` only change intent status.
- **R8 closing date**: payment date = provider `paidAt` in the org timezone; if it falls on/before the closing date
  (A1), post on the first open day and note the original date on the payment.
- **R9 currency**: M7 offers online pay only for invoices in the base currency (`PORTAL_CURRENCY_UNSUPPORTED`;
  the Pay button is hidden). Foreign-currency invoices need an exchange-rate rule (Q2).

## Slices

Reordered from the suggestion: the engine comes first so the accounting rules land with tests before any UI, and the
portal slice is then mostly web work on finished endpoints.

### M7a: online payments engine + invoice pay link (server-heavy)

**Scope**: provider port, test provider, intents, webhook → Payment Received, invoice share token and the public
invoice/pay API, Payments settings, per-invoice payment options. Minimal web: settings page, invoice toggles,
the test checkout page, Payment Received badge.

**Data model**

System migration `2026xxxx_ob_payments_system`:

- `ob_payment_routes`: `provider`, `provider_ref`, `tenant_id`, `intent_id`, unique (`provider`, `provider_ref`).
  Lets a webhook find its tenant without trusting metadata.
- Unique index on `payment_links.link_id` (lookups are unindexed today; also guarantees token uniqueness).

Tenant migration `2026xxxx_ob_payments`:

- `ob_payment_intents`: `id`, `public_ref` (random, unique), `invoice_id`, `customer_id`, `link_id` (payment_links id),
  `provider`, `provider_ref` (unique with provider), `method` nullable, `amount` DECIMAL(13,3), `currency_code`,
  `status` (`created | pending | succeeded | failed | expired | canceled | refunded`), `received_amount`,
  `applied_amount`, `fee_amount` nullable, `payment_received_id` unique nullable, `needs_review` bool,
  `review_reason`, `payer_name`, `payer_email`, `client_ip`, `expires_at`, `completed_at`, timestamps.
- `ob_payment_events`: `id`, `provider`, `provider_event_id`, unique (`provider`, `provider_event_id`), `intent_id`,
  `type`, `payload_sha256`, `result` (`posted | ignored | flagged | error`), `error`, `received_at`.
- `ob_invoice_payment_options`: `invoice_id` unique, `card` bool, `bank` bool, `allow_partial` bool.
- Settings group `ob_payments` (engine settings store): `provider`, `deposit_account_id` (default Undeposited Funds),
  `default_card`, `default_bank`, `allow_partial` (default true), `link_days` (default 180).

**API** (module `modules/ob/Payments`, plus `modules/ob/Portal` for public routes)

Authenticated:

| Method  | Path                                                 | Notes                                                                                |
| ------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| GET     | `/api/ob/payments/settings`                          | provider list with `enabled`, methods, deposit account, defaults                     |
| PUT     | `/api/ob/payments/settings`                          | deposit account must be UF or an other-current-asset / bank account in base currency |
| GET/PUT | `/api/ob/invoices/:id/payment-options`               | card / bank / allow partial; defaults from settings                                  |
| POST    | `/api/ob/invoices/:id/share-link`                    | `{expiry_date?}` → `{token, url, expires_at}`; rotates like B2                       |
| DELETE  | `/api/ob/invoices/:id/share-link`                    | revoke                                                                               |
| GET     | `/api/ob/payments/intents?invoice_id=&needs_review=` | list for the invoice activity panel and a review queue                               |
| POST    | `/api/ob/payments/intents/:id/resolve`               | clear `needs_review` with a note (audit-logged)                                      |

Public (`@PublicRoute() @AuthThrottle()`):

| Method | Path                                  | Notes                                                                                                       |
| ------ | ------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| GET    | `/api/ob/public/invoices/:token`      | whitelisted view: org name/logo/address, invoice lines, totals, balance, due date, payment options          |
| GET    | `/api/ob/public/invoices/:token/pdf`  | PDF through the engine's invoice PDF service                                                                |
| POST   | `/api/ob/public/invoices/:token/pay`  | `{amount, method, payer_name?, payer_email?}` → `{redirect_url}`; cancels earlier open intents of this link |
| GET    | `/api/ob/public/payments/:public_ref` | status for the return page (`pending`, `succeeded`, `failed`)                                               |

Webhook (public, not on the 30/min auth throttle; body limit 256 KB; signature required):
`POST /api/ob/payments/webhooks/:provider` → 200 `{received: true}` on success or duplicate; 200 `flagged` when the
engine refuses the posting (closed period, etc.: the event is recorded and the intent goes to the review queue with
reason `posting_failed`); 409 `WEBHOOK_UNKNOWN_REF` for an unknown checkout reference (logged at error, so the
provider retries); 400 on bad/missing signature; 404 for an unknown or disabled provider. The pay endpoint writes the
system-DB route row before it returns the checkout URL; if it cannot, the intent is marked failed and the customer gets
503 `PORTAL_CHECKOUT_UNAVAILABLE`. Online pay also needs a known organization base currency (exchange rate 1).

Errors: `PORTAL_LINK_NOT_FOUND` (404), `PORTAL_LINK_EXPIRED` (410), `PAYMENTS_NOT_ENABLED`, `PAYMENT_METHOD_NOT_OFFERED`,
`PORTAL_INVOICE_NOT_PAYABLE` (draft, voided, paid), `PORTAL_CURRENCY_UNSUPPORTED`, plus R2 errors.

**Web (`packages/web`)**

- Settings → **Payments**: provider status ("Test payments (development)" / "Stripe: not configured"), deposit
  account picker (defaults to Payments to deposit), which methods appear on new invoices, allow partial payments.
- Invoice form: **Online payments** section above the footer (card / bank transfer toggles), shown only when a
  provider is enabled (UX_PARITY_SPEC §4 invoice form).
- Payment Received view: "Online payment" tag, provider reference, link to the invoice.
- Public `/pay/test/:providerRef` page (test provider only) with Approve / Decline / Approve partial.

**Acceptance**

- [ ] Paying through the test provider creates one Payment Received to the configured deposit account; GL balances.
- [ ] Partial payment leaves the correct balance; a second payment closes the invoice.
- [ ] Re-delivered and concurrently delivered events create exactly one payment.
- [ ] Overpayment and amount mismatch post the received amount, excess as customer credit, flagged for review.
- [ ] Failed/expired checkout posts nothing.
- [ ] Bad signature → 400, nothing stored except a log line.
- [ ] A token of org A cannot read or pay anything in org B; an `ObInvoice` token does not open upstream routes and an
      upstream `SaleInvoice` uuid does not open ours.
- [ ] Test provider refuses to start with `NODE_ENV=production` (unless the explicit demo flag is set).
- [ ] Public routes return 429 after the throttle limit.

**Tests**

- Unit (Jest, tests first): minor-unit conversion per exponent; R2 validation; R3/R4 settlement allocation; event
  claim duplicate handling; test-provider HMAC sign/verify incl. tampered body and stale timestamp (5-min window);
  token resolver (length bounds, expiry, wrong type).
- Server e2e `test/ob-payments.e2e-spec.ts`: full flow with the test provider; duplicate event; parallel delivery of
  the same event (`Promise.all` × 5); two intents both paid → second flagged with credit; voided invoice then paid;
  bad signature; cross-org token; upstream `/payment-links/:uuid/invoice` cannot open an `ObInvoice` token.
- Playwright `packages/web/e2e/payments-settings.spec.ts`: enable test provider methods, toggle on an invoice.

**Invariant checks** (`accounting_invariants.py`, prefix `m7_`)

- `m7_online_payment_posts`: create invoice, share link, pay 40% then the rest via the test provider; each payment's
  GL balances, deposit account rises by the paid total, invoice balance 0, A/R back to the start.
- `m7_webhook_idempotent`: replay the same signed event 10 times, sequential and parallel → one Payment Received.
- `m7_overpayment_credit`: two intents paid → applied ≤ invoice total, excess equals customer credit, flagged.
- `m7_failed_posts_nothing`: decline → no GL rows, intent `failed`.
- `m7_bad_signature_rejected`: 400 and no payment.

**Upstream files**: `modules/App/App.module.ts` (register `ObPaymentsModule`, `ObPortalModule`). Nothing else.

### M7b: customer portal (web-heavy)

**Scope**: public pages in `packages/web` for an invoice link, an estimate link (the missing B2 page) and a customer
portal; customer portal links; statements and PDFs in the portal; "Pay now" in invoice emails; "Share link" actions.

**Data model**: none new beyond `payment_links` rows of type `ObCustomerPortal`. Portal views are recorded in a tenant
table `ob_portal_views` (`link_id`, `resource_type`, `resource_id`, `viewed_at`, `client_ip`) so the invoice shows
"Viewed" (familiar status) and the activity panel lists views.

**API**

Authenticated: `POST/DELETE /api/ob/customers/:id/portal-link` (`{expiry_date?}`, default 30 days, rotates).

Public (`@PublicRoute() @AuthThrottle()`, all scoped to the link's customer):

| Method | Path                                                                           | Notes                                                                                                              |
| ------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| GET    | `/api/ob/public/portal/:token`                                                 | org header, customer name, open balance, overdue, open invoices, paid invoices (last 12 months), pending estimates |
| GET    | `/api/ob/public/portal/:token/invoices/:invoiceId` (+ `/pdf`, `/pay`)          | invoice must belong to the customer, else 404 (never 403, no existence oracle)                                     |
| GET    | `/api/ob/public/portal/:token/estimates/:estimateId` (+ `/accept`, `/decline`) | delegates to B2 `respondPublic` logic                                                                              |
| GET    | `/api/ob/public/portal/:token/statement/pdf?from=&to=`                         | B3 statement PDF; range max 24 months                                                                              |

Response DTOs are explicit whitelists (no account ids, costs, internal notes, other customers, user names).

**Web (`packages/web`)**

- New `publicLayout` route group without `requireSession` and without the app shell: org logo/name header, no
  navigation into the app, no session cookie read or written, `noindex` meta, `Referrer-Policy: no-referrer`.
- `/invoice/:token`: invoice summary card (amount due, due date, status), line table, **Download PDF**, **Pay**
  (amount field when partial is allowed, method choice), return page with the result.
- `/estimate/:token` (B2's existing URL): estimate view, **Accept** with typed name, **Decline** with reason.
- `/portal/:token`: tabs **Open invoices**, **Paid**, **Estimates**, **Statements**; select several open invoices is
  out of scope (one invoice per payment in M7).
- Internal: invoice row action and Save split menu **Share link** (copy dialog with expiry), customer page
  **Share portal link**, invoice activity panel shows Sent / Viewed / Paid online. Wording is our own.
- Invoice email: the "View invoice" button opens `/invoice/:token` and reads "Pay invoice" when online payment
  is enabled for that invoice. The same link is reused across sends while valid (no new token per send). A draft or
  voided invoice has no public page: share links are refused (400) and its email goes out without the button.

**Acceptance**

- [ ] A customer opens the emailed link, downloads the PDF and pays with the test provider; the invoice shows Paid.
- [ ] Portal lists only that customer's documents; guessing another invoice id returns 404.
- [ ] Estimate accept/decline through the portal matches B2 rules (one-shot, closed estimates refused).
- [ ] Statement PDF downloads and matches `GET /ob/customers/:id/statement/pdf` for the same range.
- [ ] Revoked or expired link shows a friendly "link no longer works, contact <org>" page (410/404).
- [ ] Public pages work with no session and never expose app navigation.

**Tests**

- Unit (vitest): portal view-model mapping, amount input validation, money formatting, route guard bypass for public routes.
- Server e2e `test/ob-portal.e2e-spec.ts`: portal scoping (two customers, two orgs), id guessing, estimate via portal,
  statement range limit, view tracking, email link reuse.
- Playwright `packages/web/e2e/portal.spec.ts`: invoice link → PDF → pay (test provider) → Paid; portal tabs; estimate
  accept; expired link page. Runs against the live stack per AGENTS rule 2.

**Invariant checks**: `m7_portal_payment_end_to_end` (portal token → pay → Payment Received balances, A/R aging for
the customer drops by the amount); `m7_portal_scoping` (org B token cannot read org A invoice; customer X token cannot
read customer Y invoice).

**Upstream files**: `SaleInvoices/commands/SendInvoiceInvoiceMailCommon.service.ts` (ask an optional
`OB_INVOICE_LINK_PROVIDER` injection token for the button URL, falling back to the upstream link). One line in
`UPSTREAM_DIFF.md`.

### M7c (P1): Stripe adapter, refunds, processing fees

- **Stripe adapter**: `providers/stripe.provider.ts` on the upstream client; Checkout Session with `card` and
  `us_bank_account` (ACH; `payment.succeeded` only on `checkout.session.async_payment_succeeded` for ACH,
  `pending` until then). Enabled only when both env keys are set; settings page says "not configured" otherwise.
  Unit tests use recorded fixture events signed with a test secret through Stripe's own `generateTestHeaderString`;
  no network.
- **Refunds**: `POST /api/ob/payments/intents/:id/refund` (full only in M7c) → provider refund → on
  `refund.succeeded`, void the Payment Received (A1). Deposited payment → flagged, not voided (Q3).
  Invariant `m7_refund_voids_payment` (reversal rows, invoice balance restored, GL balanced).
- **Fees**: when the deposit account is a clearing account and the provider reports `feeMinor`, post an Evenbooks
  `ObPaymentFee` document Dr fee expense / Cr clearing (GL reference type of its own, voidable). With UF as deposit
  account fees are never auto-posted (A5 rule). Invariant `m7_fee_posting` (clearing = gross − fees − payouts).
- **Upstream files**: none expected (the adapter imports `StripePaymentService`).

M7c as built (2026-12-14):

- `providers/stripe.provider.ts` wraps the upstream client (`StripePaymentService.stripe`, read lazily) and is enabled
  only when `STRIPE_PAYMENT_SECRET_KEY` and `STRIPE_PAYMENT_WEBHOOKS_SECRET` are both set. Webhook route
  `/api/ob/payments/webhooks/stripe`, header `stripe-signature`, verified with `constructEvent` (300 s tolerance).
  Checkout sessions without `ob_intent_ref` (upstream invoice checkouts) are ignored, never retried.
- The port's `verifyWebhook` may return `null` for a verified event Evenbooks does not act on (ACH completed but
  unpaid, pending refunds, other types); the webhook answers 200 `ignored`.
- Refunds: `POST /api/ob/payments/intents/:id/refund` (Payment Received Delete permission, as A1 void) claims the
  intent (`refunding`), calls `provider.refund` outside any transaction (a refusal puts it back to `succeeded`, 502),
  and the books change on `refund.succeeded`: the A1 void runs inside the settlement transaction
  (`VoidDocumentService.voidDocument` takes an optional outer transaction). A refund the provider confirms at once
  (Stripe card refunds) is settled immediately under the event id `refund:<refund id>`; the later webhook is ignored
  because the intent is already `refunded`. The test provider confirms through a signed webhook delivery that the
  response returns for replay.
- Refund metadata carries `ob_provider_ref` (the Checkout Session id), which is how a Stripe refund event finds the
  intent. Tenant migration `20261221130000_ob_payment_refunds` adds `provider_refund_id`, `refund_requested_at`,
  `refunded_at`.
- Processing fees were not built (see `KNOWN_ISSUES.md`, M7c).

## Security checklist (all slices)

- 256-bit tokens, default expiry (invoice 180 days, portal 30 days, configurable), rotation on re-share, revoke;
  revoked on invoice void/delete and customer deactivation (subscribers).
- `@AuthThrottle()` on every public read/write; an extra per-token limit on `/pay` (10 intents per hour).
- Tenant switch only via the token's `tenant_id`; webhook tenant only via `ob_payment_routes`.
- Webhook: raw-body signature check, timestamp tolerance, unknown events ignored, no secrets in logs.
- PDFs and public JSON go through whitelisted DTOs; 404 for out-of-scope ids.
- No keys in git; `.env.example` lists the variable names with empty values only.

## Open questions

- Q1. Store portal tokens hashed (SHA-256 in `link_id`) instead of raw as B2 does? Safer if the system DB leaks, but
  "copy the link again" then has to rotate the token. Proposal: keep B2's raw tokens in M7 for consistency, revisit
  in the M8 security review.
- Q2. Foreign-currency invoices: allow online payment at the invoice's exchange rate with FX gain/loss on the
  payment, or stay base-currency only (proposed for M7)?
- Q3. Refund of a payment already in a bank deposit: block, or post a refund document (Dr A/R / Cr bank) and reopen
  the invoice? Needs an accounting decision before M7c.
- Q4. Which host serves the public pages in production: `packages/web` has no Dockerfile yet (M8-ops note), and
  `BASE_URL` points at the classic app today. M7b needs `packages/web` deployable or an `OB_PORTAL_BASE_URL`.
- Q5. Pay several invoices in one checkout from the portal (one Payment Received with several lines)? Proposed P2.
- Q6. Which user is the actor for webhook-created payments in the audit log: the org owner (upstream picks the first
  active user) or a system "Online payments" actor? Proposal: the owner, with `source = online_payment` on the row.
