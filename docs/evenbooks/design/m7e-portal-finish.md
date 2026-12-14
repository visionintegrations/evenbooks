# M7e: portal completion (design)

Status: design only, 2026-12-14. Branch `ws/m7e-portal-finish`, one PR. Builds on `m7-portal-payments.md` (M7a-c),
`m7d-refunds-fees.md` (M7d, PR #63), A1 void, A5 deposits. Closes the Milestone 7 portal row in `ROADMAP.md`.

Scope: (1) the invoice "Viewed" indicator, (2) a web control to void a processing fee, with the engine guard fixed,
(3) the quarantined portal and refund Playwright specs running in CI, (4) the real bugs from the M7a-d reviews.
No posting rule changes except the fee void guard.

## 1. "Viewed" tracking

**Found in code.** Nothing is built. `KNOWN_ISSUES.md` (M7b) lists `ob_portal_views` as missing. Public routes
(`Portal/Portal.controller.ts`) are `@PublicRoute()` GETs; they record nothing. The web status label comes from
`invoiceStatus()` in `packages/web/src/features/invoices/invoice-schema.ts` (Paid, Draft, Overdue n days, ...).

**Decisions**

- **V1. A beacon, not the GET.** The public page sends `POST .../viewed` from the browser after it has rendered.
  The data GETs record nothing. Mail link scanners such as Safe Links prefetch the URL but do not run the page's
  script, and API clients do not send the beacon, so neither counts as a view. The page sends the beacon only when
  `document.visibilityState === 'visible'` about 1.5 seconds after render (a hidden prerender or a background tab
  that is never shown sends nothing). The server also skips any user agent matching `HeadlessChrome`, `bot`,
  `crawler`, `spider` or `preview` (case-insensitive) with a 204. This is **best effort, not a guarantee**: a
  scanner that runs scripts in a normal-looking browser is still counted.
- **V2. The org's own users do not count.** If the browser has an Evenbooks session (`getSession()` in
  `lib/auth/session.ts`), the public page sends that session's bearer token and `organization-id` with the beacon,
  and only with the beacon. The beacon is a `@PublicRoute`, so no guard verifies the token; the service does it
  itself with the existing M8a `AuthSocketAuthorizationService.authorize(token, organizationId)` (the same
  `JwtService` secret, issuer, audience and algorithm as the Passport JWT strategy, plus the M8a revocation check
  and the "organization requires two-step sign-in but the user has none" check). It returns the user's tenant. Only
  a valid, fully signed-in user whose tenant is the link's tenant is ignored (204, nothing recorded). Everything
  else counts as anonymous and the view **is** recorded: a garbage, expired or revoked token (M8a
  `tokens_valid_after`), a first-step-only sign-in (the two-step challenge token is not a JWT), or a user of another
  company. The beacon never fails because of auth. A staff member who is signed out and opens the link is counted.
  This is accepted and documented.
- **V3. One row per invoice and source, kept up to date.** We record the first view, the last view and a count.
  We keep no per-hit log, no IP address and no user agent, because nothing in the product needs them
  (privacy: the server reads the user agent only to skip scanners and never stores it). The table keeps the name the
  M7b design gave it.
- **V4. The indicator never changes the status.** Paid, Overdue and the other labels stay as they are. A sent,
  unpaid, not-voided invoice that has been viewed shows a second line under its status: "Viewed" plus the date of the
  last view. Its tooltip gives the first view and the view count. The invoice page header shows "Viewed on <first>"
  (and "last viewed <date>" when the dates differ) beside the status. The wording is our own. No GL effect.

**Data model.** A new tenant migration `20261226120000_ob_portal_views.ts` (sorts after the newest
migration on main, `20261225120000_ob_report_schedules.ts`; once run on a slot the name is frozen) creates `ob_portal_views`: `id`, `resource_type` (`SaleInvoice`), `resource_id`,
`source` (`invoice_link` | `portal`), `first_viewed_at`, `last_viewed_at`, `view_count` int, unique
(`resource_type`, `resource_id`, `source`). Writes are upserts with knex `.insert(...).onConflict(['resource_type', 'resource_id', 'source']).merge({ last_viewed_at, view_count: view_count + 1 })` (MySQL `ON DUPLICATE KEY UPDATE`). A voided or
deleted invoice keeps its rows, which are history. Its links are already revoked, so the rows stop changing.

**API** (new code in `ob/Portal/PortalViews.service.ts`, routes on the existing controllers):

| Method | Path                                                      | Notes                                                                                                     |
| ------ | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| POST   | `/api/ob/public/invoices/:token/viewed`                   | `@PublicRoute() @AuthThrottle()`; same token checks as the GET; 204 always on a valid link, 404 otherwise |
| POST   | `/api/ob/public/portal/:token/invoices/:invoiceId/viewed` | as above, scoped to the link's customer (404 for another customer's invoice)                              |
| GET    | `/api/ob/invoices/views?ids=1,2,...` (max 200)            | `SaleInvoice` View; `[{ invoice_id, first_viewed_at, last_viewed_at, view_count }]` (sources summed)      |

The portal summary page counts as no view. Only opening a single invoice counts.

**Web.** `PublicInvoicePage.tsx` and the `/portal/$token/invoices/$invoiceId` route component (not the shared
`PublicInvoiceView`, which the portal summary also renders) call the beacon once per mount with `fetch(..., {
keepalive: true })` and ignore its result. `InvoicesPage.tsx` fetches views for the visible page in one call.
`InvoiceFormPage.tsx` shows the header line. The new helper `viewedLabel(views)` sits beside `invoiceStatus()`.

**Acceptance**

- [ ] A customer opens a shared link signed out: the invoice list and invoice page show "Viewed" with today's date.
- [ ] The same link opened in a browser signed in to that company records nothing (count unchanged).
- [ ] Signed in to a different company: counted (that is a customer-side view).
- [ ] Opening an invoice from the portal counts; the portal summary alone does not.
- [ ] A draft, voided, paid-and-viewed and never-viewed invoice show the right line (paid keeps "Paid", plus the
      line if it was viewed while open; voided shows no line).
- [ ] The beacon on a revoked or expired token is 404 and writes nothing.

**Tests.** Server unit: upsert, the own-tenant exclusion (a valid token for the same tenant, a valid token for another
tenant, a garbage token) and the 200-id cap. Web vitest: `viewedLabel`, beacon called once, beacon sends auth only
when a session exists. Playwright: in `portal.spec.ts`, after the signed-out open, the invoice list shows "Viewed".
`portal-isolation.spec.ts`: company B's token on A's invoice id to the portal beacon gives 404 and A's count stays
unchanged.

**Invariant.** `m7e_view_posts_nothing`: a beacon leaves the trial balance and A/R unchanged.

## 2. Void a processing fee from the web

**Found in code.** `PaymentFee.service.ts` `voidFee()` refuses an already voided fee and a fee dated on or before
the closing date. It reads the closing date with `getClosingDate()` directly, so the closing-date override and
transactions-locking hook that A1 uses do not apply. It does **not** check bank reconciliation or bank-feed matches:
A1 `VoidDocument.service.ts` refuses `DOCUMENT_RECONCILED` and checks bank links, but fee rows can sit on a
reconciled clearing or bank account and still be reversed. This is a real correctness bug: a reconciled
balance changes after the fact. The stored rows are also read without `forUpdate`. The web dialog shows the fee
read-only (`RefundOnlinePaymentDialog.tsx`, line 136).

**Engine decision (fix here).** `voidFee()` gets the same guards as an A1 void:

1. `lockingGuard.transactionsLockingGuard(feeDate, TransactionsLockingGroup.Sales)` replaces the raw closing-date
   check and honours the override in the same way A1 does. The service catches the guard's error and rethrows
   `PAYMENT_FEE_PERIOD_CLOSED` (409), so the web error mapping keeps one code.
2. Lock the fee's ledger rows (`forUpdate`). If any row is in `bank_reconciliation_transactions`, refuse with
   `PAYMENT_FEE_RECONCILED` (409, `{ reconciliation_id }`). If any row is matched to a bank-feed posting, refuse with
   `PAYMENT_FEE_MATCHED` (409).
3. Move both checks into one shared helper `ob/Void/ledgerGuards.ts`:
   `assertLedgerRowsUnlocked(trx, { glTypes, referenceId, glIds }, codes)`. `codes` is supplied by the caller:
   `{ reconciled, matched, categorized? }`. A1 (`VoidDocument.service.ts`) keeps `DOCUMENT_RECONCILED`,
   `DOCUMENT_MATCHED_TO_BANK` and its categorized-bank-line refusal `DOCUMENT_FROM_BANK_FEED`
   (`uncategorized_cashflow_transactions`); the fee void passes `PAYMENT_FEE_RECONCILED` and `PAYMENT_FEE_MATCHED` only (a fee
   is never created from a bank-feed line, so it skips the categorized check). The existing A1 specs and the web error mapping stay green. If moving
   A1 onto the helper turns out risky, A1 stays as it is and only the fee void uses the helper.

The reversal stays dated on the fee date (D5). Undoing a fee in a closed period is a journal entry in an open period,
and the error message says so.

**Web.** A new `features/payments/PaymentFeeDialog.tsx`:

- **Entry points.** (a) In the Refund dialog, the "Processing fee" line gets a **Void fee** text button.
  (b) On Sales transactions and the customer's transaction list, the online payment row's actions show
  **Processing fee** whenever the intent has a fee document, even when nothing is left to refund. This is needed
  because the Refund action disappears once a payment is fully refunded.
- **Dialog.** It shows the fee amount, date, account, status and the voided date and reason if any. It has an
  optional **Reason** field (500 characters) and a destructive **Void fee** button. The confirm text, in our own
  words: "This reverses the fee in your books on its original date. The payment provider still keeps the fee."
- **Permission.** `can('PaymentReceive', 'Delete')`, the same rule as the engine. Without it the button is hidden
  and the fee stays read-only.
- **Errors**, shown inline in the dialog:
  - `PAYMENT_FEE_PERIOD_CLOSED`: "The fee is in a closed period. Record a journal entry in an open period."
  - `PAYMENT_FEE_RECONCILED`: "The fee is part of a bank reconciliation. Undo that reconciliation first."
  - `PAYMENT_FEE_MATCHED`: undo the bank match first.
  - `PAYMENT_FEE_ALREADY_VOIDED`: refetch the fee, then show it as voided.
  - `PAYMENT_FEE_NOT_FOUND` and 5xx: a generic retry message.
- **Data.** `ds().voidOnlineFee(id, reason)` (engine plus demo data source). On success it invalidates
  `onlineFees(intentId)` and `onlinePayments()`.

**Acceptance**

- [ ] A user with Delete permission voids a posted fee. The fee shows "Voided" with the date. The GL is reversed
      (fee account and clearing account back to start).
- [ ] A user without the permission sees no Void button.
- [ ] A fee in a closed period gives the closed-period message and the GL is unchanged.
- [ ] A fee whose clearing row is reconciled gives the reconciliation message and the GL is unchanged.
- [ ] A fully refunded payment's fee can still be opened and voided.

**Tests.** Server unit: the guard helper (reconciled, matched, locked, override). `voidFee` and the A1 void call the
same helper (the existing A1 specs stay green). Web vitest: the dialog (permission, each error code, success
invalidation). Playwright: `online-refund.spec.ts` gets a final step that voids the fee and asserts the "Voided" state.

**Invariants.** `m7e_fee_void_reconciled_refused` posts a fee to a clearing account, reconciles that account (BankFeed
reconcile API), then voids: 409 and the GL is unchanged. The existing `m7_fee_posting` void check stays as it is.

## 3. CI: run portal.spec and online-refund.spec

**Found in code.** The `test_web_e2e` job in `.github/workflows/web-e2e.yml` has `mysql` and `redis` services and
starts the server with `NODE_ENV=production`. The `.env` it writes has no `OB_PAYMENTS_TEST_PROVIDER`, no
`GOTENBERG_*` and no `OB_PORTAL_BASE_URL`. The specs call `test.skip(!provider.enabled)`. `expectPdf` soft-skips on a
503 `PDF_SERVICE_UNAVAILABLE`. With these settings, three tests skip silently. Team Ops owns this file and reviews the
diff.

**Changes** (Team Ops constraints):

1. **Job time.** The job takes about 10 minutes today and must stay under about 20. Expected cost: about 1 minute to
   pull the Gotenberg image, about 3 minutes for the two portal tests and about 2 minutes for the refund test.
   `timeout-minutes` stays 60 as the hard stop. If the job goes over 20 minutes, the implementer reports back before
   merging; trimming specs is not the fix.
2. **Gotenberg service** beside mariadb and redis, with a pinned tag that matches the compose major version
   (`gotenberg/gotenberg:7.10.2`; check that the tag exists, never `latest`):

   ```yaml
   gotenberg:
     image: gotenberg/gotenberg:7.10.2
     ports:
       - 3100:3000 # not 9000: S3_ENDPOINT already uses localhost:9000
     options: >-
       --add-host=host.docker.internal:host-gateway
       --health-cmd="curl -fsS http://localhost:3000/health"
       --health-interval=5s --health-timeout=5s --health-retries=24
   ```

   `docker-compose.yml` and `docker-compose.prod.yml` pin the same `gotenberg/gotenberg:7.10.2` (the tag is checked
   against Docker Hub). Gotenberg calls back to the host through `host.docker.internal:host-gateway`, so the CI
   server must listen on `0.0.0.0`, not only on loopback.

   Service health checks gate the job's start. An extra step before Playwright runs
   `curl --fail --retry 30 --retry-connrefused --retry-delay 1 http://127.0.0.1:3100/health` so the dependency is
   explicit in the log.

3. **Server `.env` additions.** The only new values are flags and URLs; there are no secrets.

   ```
   GOTENBERG_URL=http://127.0.0.1:3100
   GOTENBERG_DOCS_URL=http://host.docker.internal:3000/public/   # Gotenberg loads the page back from the host server
   OB_PAYMENTS_TEST_PROVIDER=true
   OB_PAYMENTS_TEST_PROVIDER_ALLOW_PROD=true                     # the job runs NODE_ENV=production; CI only
   OB_PORTAL_BASE_URL=http://127.0.0.1:5220                      # public and test-checkout links open the web app
   ```

   The test provider stays the local fake. It needs no Stripe keys and makes no outbound calls (checkout is our own
   `/pay/test/:ref` page). `OB_PAYMENTS_TEST_WEBHOOK_SECRET` is left unset: the provider then makes a random
   per-process secret, so the workflow contains no secret. No `STRIPE_*` variable is set.

4. **Strict mode, so a skip can't hide again.** The Playwright step sets `E2E_REQUIRE_TEST_PROVIDER: '1'` and
   `E2E_REQUIRE_PDF: '1'`. The spec helpers (`enableTestProvider` in both specs, `expectPdf`, and
   `expectStatementPdfOrUnavailable`) then fail instead of skipping. Local runs without the flags behave as they do
   today.
5. **Path filters.** Add the same lines to **both** the `push` and the `pull_request` blocks:
   `packages/server/src/libs/chromiumly/**`, `packages/server/src/modules/ChromiumlyTenancy/**`,
   `packages/server/src/modules/PaymentLinks/**`, `packages/server/src/modules/ob/Void/**`,
   `packages/server/src/modules/ob/BankDeposits/RefundedPayments.ts`. `ob/Portal/**` and `ob/Payments/**` (the
   refund and fee module) are already listed.
6. **Un-quarantine order.** In the same PR: make the CI changes, then get the "Web Playwright tests" job green **twice
   in a row** on the same head (re-run the job once). Only then commit the removal of the two quarantine entries from
   `KNOWN_ISSUES.md` (M7b `portal.spec.ts`, M7d `online-refund.spec.ts`). Link both run URLs in the PR body.

**Acceptance.** The job log shows `portal.spec.ts` (2 tests) and `online-refund.spec.ts` passed, not skipped. The PDF
assertions ran: there is no "PDF service is unavailable" annotation. There are two consecutive green runs, and the
job takes under 20 minutes.

## 4. Review follow-ups: checked in code

### In scope (real correctness or security bugs)

| #   | Item                                                                                                                          | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | Upstream `POST /sale-invoices/:id/generate-link` (`SaleInvoices.application.ts:290`, `GenerateInvoicePaymentLink.service.ts`) | **No tenancy gap:** the model is tenant-scoped, `tenantId` comes from context, and the route needs `SaleInvoice` Edit. **Real gap:** it makes `SaleInvoice`-type links (`publicity` may be `public`) for **draft or voided** invoices. The upstream public routes (`PaymentLinks/GetInvoicePaymentLinkMetadata.ts`, `GetPaymentLinkInvoicePdf.ts`, `CreateInvoiceCheckoutSession.ts`) serve them without checking delivered or voided. M7b's `revokeShareLink` deletes only `ObInvoice` links, so these survive a void or delete. | (a) An `ob` subscriber on `saleInvoice.onPublicLinkGenerating` refuses draft and voided invoices (400 `INVOICE_NOT_SHAREABLE`). (b) `revokeShareLink` also deletes `SaleInvoice`-type links for the invoice. (c) A one-line call in each of the three upstream services to a new `ob` helper `assertInvoicePublic(invoice)` (delivered and not voided, else 404) covers links made before this fix.                                                                                                                                                                                                                                                                                                                                               |
| B2  | Upstream `libs/chromiumly/GotenbergUtils.ts`                                                                                  | It uses `new Axios({...})`, and the bare class has no `validateStatus`, so it **resolves on a 4xx or 5xx**: the PDF route sends Gotenberg's error body as `application/pdf`. Network errors are caught and swallowed (`console.error`, returns `undefined`).                                                                                                                                                                                                                                                                      | Set `validateStatus: s => s >= 200 && s < 300` and rethrow as `GotenbergError`. `ob/Portal/Portal.pdf.ts` `sendPdf` also refuses a buffer that does not start with `%PDF-` (503 `PDF_SERVICE_UNAVAILABLE`). Unit test with a mocked 500 and a mocked `ECONNREFUSED`. `GotenbergError` is a `ServiceError` (`PDF_SERVICE_UNAVAILABLE`, 503), so every upstream caller returns a clean JSON 503 through the global filter: `SaleInvoicePdf`, `GetSaleEstimatePdf`, `SaleReceiptsPdf`, `GetCreditNotePdf`, `GetPaymentReceivedPdf`, `ExportPdf`, `TableSheetPdf` (none catch), and `ob/Statements/StatementsPdf` (already catches and returns 503 `PDF_RENDER_FAILED`). Mail jobs that attach a PDF now fail instead of sending a broken attachment. |
| B3  | Fee void ignores reconciliation and bank matches                                                                              | See section 2.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Section 2.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| B4  | M7d: no invariant for a deposit after a partial refund                                                                        | The code handles it (`RefundedPayments.ts` nets refund documents out of the Undeposited Funds item), but no invariant checks it (AGENTS rule 1).                                                                                                                                                                                                                                                                                                                                                                                  | `m7e_deposit_after_partial_refund`: pay 200 into UF, partial refund 50, A5 deposit offers 150, UF nets to 0, bank +150, every document balanced.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| B5  | `portal-isolation.spec.ts` mismatched `organization-id` loop (around line 298) covers only the summary and the invoice GET    | The pay, PDF and estimates routes and the new beacon are not run with the other company's header. The pay route has only negative checks, so a 404 for every request would also pass.                                                                                                                                                                                                                                                                                                                                             | Extend the loop to `/pdf`, `/pay`, `/estimates/:id` and `/viewed`. Add a positive control: the token's own invoice `/pay` returns 200 with a checkout reference. This is possible now that CI runs the test provider.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

### Deferred (not real bugs, or minor; recorded in KNOWN_ISSUES)

- **`payment_links` unique-index pre-check.** Tokens are UUIDv4 or 256-bit random values, and the migration is
  guarded. A duplicate is not realistic. Keep the existing note for the M8 hash-at-rest work.
- **M7c: 409-then-success redelivery has no e2e.** The unit specs cover it. Test debt only.
- **M7c: refusal before anything is sent to Stripe flagged `refund_failed`.** Already fixed in M7d.
  `PaymentRefund.service.ts` releases a `ServiceError` (not configured) without the flag. Close the note.
- **M7c: test provider fail plus id-save failure returns 409.** This can only happen with the test provider and needs
  a DB write failure. Not a real bug.
- **M7d: refund document when the A1 void is refused (D6).** This is a missing feature, not a wrong posting. The
  refund stays flagged `refund_void_failed` and the user posts it by hand, as documented. Needs an orchestrator
  decision (see the open questions).
- **M7d: no refund concurrency test.** `claim()` locks the intent (`forUpdate`). Test debt.
- **M7d: `?refundable=true` unpaginated.** It is capped at 200 (`InvoicePayments.service.ts:272`). Past 200 online
  payments, older rows lose the Refund button. This is a UX limit, not a data bug.
- **M7d: `centsToDecimal` assumes 2 decimals** (`data/engine/onlinePayments.ts`, `portal-model.ts`). Online pay is
  base-currency only, and the engine validates minor units, so a 0- or 3-decimal base currency fails safely (the
  amount is refused or rounded by the client). Fix when multi-currency pay lands.

## 5. ROADMAP

If every item above lands, the PR flips the Milestone 7 portal row from ◐ to ☑. It appends: "Completed in M7e
(PR #nn): invoice 'Viewed' indicator, web fee void with reconciliation guard, portal and refund Playwright specs
running in CI." The open items in KNOWN_ISSUES (Stripe sandbox run, disputes, deposited-refund rule Q3) stay listed
there as known limits. They do not block the row.

## Upstream files edited (each gets a row in `UPSTREAM_DIFF.md`)

| File                                                                        | Change                                                      |
| --------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `packages/server/src/libs/chromiumly/GotenbergUtils.ts`                     | `validateStatus` 2xx and rethrow instead of swallowing (B2) |
| `packages/server/src/modules/PaymentLinks/GetInvoicePaymentLinkMetadata.ts` | one call to `assertInvoicePublic` (B1)                      |
| `packages/server/src/modules/PaymentLinks/GetPaymentLinkInvoicePdf.ts`      | same (B1)                                                   |
| `packages/server/src/modules/PaymentLinks/CreateInvoiceCheckoutSession.ts`  | same (B1)                                                   |

Everything else is new or `ob/` code: `ob/Portal/PortalViews.service.ts`, the `ob_portal_views` tenant migration,
`ob/Portal/InvoiceShareGuard.subscriber.ts`, `ob/Void/ledgerGuards.ts`, and edits to `PaymentFee.service.ts`,
`InvoicePayments.service.ts` and `Portal.pdf.ts`. `ObPortalModule` is already registered, so `App.module.ts` is not
touched.

## Implementation order (one PR)

1. Engine guards first, test first. Write `ob/Void/ledgerGuards.ts` with its spec. Switch A1 to it (A1 specs stay
   green). Switch `voidFee` to it and add the new error codes. Add the `m7e_fee_void_reconciled_refused` invariant.
2. B2 Gotenberg: a unit spec with a mocked 500, then the fix in `GotenbergUtils.ts`, then the `%PDF-` check in
   `sendPdf`.
3. B1 share-link guard: the subscriber, the `revokeShareLink` change, the 3 upstream one-line calls and specs. Add
   the `m7e_voided_invoice_link_refused` invariant: generate-link on a voided invoice is refused, and an old link
   returns 404 after the void.
4. Viewed engine: the migration, `PortalViews.service.ts`, the beacon routes, the views GET, specs and the
   `m7e_view_posts_nothing` invariant.
5. Web: beacon calls, `viewedLabel`, the list and header lines, `PaymentFeeDialog` and its entry points, and vitest.
6. B4 invariant `m7e_deposit_after_partial_refund`. B5 isolation spec extension.
7. Playwright additions (Viewed in `portal.spec.ts`, fee void in `online-refund.spec.ts`, strict-mode env in helpers).
8. `web-e2e.yml` (section 3). Push, get two consecutive green runs, then remove the KNOWN_ISSUES quarantine entries.
   Update KNOWN_ISSUES: close the M7b "Viewed not built" line and the M7d "fee void has no web control" line, and
   move the deferred items above into their sections. Add the `UPSTREAM_DIFF.md` rows and flip the `ROADMAP.md` row.
9. Before calling it done (AGENTS rule 2): the targeted server specs, the web vitest, the full web Playwright suite
   on a slot with Gotenberg and the test provider, and `python scripts/evenbooks/accounting_invariants.py <api>`
   (all `m7*` checks green).

## New invariants (`scripts/evenbooks/accounting_invariants.py`)

`m7e_view_posts_nothing`, `m7e_fee_void_reconciled_refused`, `m7e_deposit_after_partial_refund`,
`m7e_voided_invoice_link_refused`. All four skip with `[SKIP]` when the test provider is off, as `m7d_checks` does.

## Open questions for the orchestrator

- **Q1 (B1).** Is it acceptable to edit 3 upstream `PaymentLinks` files? The alternative is to refuse the upstream
  `generate-link` route outright for every invoice. The new web app does not use it, but the classic UI's "Share link"
  does. Recommendation: the guard, so the classic UI keeps working until `/classic` is removed.
- **Q2 (D6).** Should a refund document be posted when the A1 void of a full refund is refused (closed period or
  reconciled)? Recommendation: defer. Today's flag is safe, and the fallback needs its own dating rule.
- **Q3.** Gotenberg 7 to match compose, or move CI and compose to 8 together? Recommendation: stay on 7 here; an
  upgrade is Team Ops' call.
