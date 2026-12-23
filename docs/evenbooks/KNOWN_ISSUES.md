# Known issues

## Classic Playwright runs at `/` in CI only

Since the switch (design `m8-web-image.md`, PR 3) the stack serves the classic app at `/classic`, but the classic
Playwright suite (`e2e.yml`, `screenshots.yml`) still runs on `vite preview` at `/` (the build default). No suite
runs classic under `/classic` behind Envoy; `packages/web/e2e/classic-handoff.spec.ts` covers the sign-in handoff there.

## Upstream e2e failures (inherited)

These Playwright tests also fail on the upstream engine's `develop` branch. That was checked on 2026-12-12
against upstream's own E2E runs, which show the same 8 failures with 223 passing. Evenbooks PRs are judged on "no
new failures". Fix these when we rebuild the affected screens, or pick up upstream's fix during a sync.

| Spec                                  | Tests                                                                                    | Symptom                                                                       |
| ------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `e2e/bank-rules.spec.ts`              | create, create all-accounts, edit, drag priority, delete                                 | `getByRole('menuitem', { name: /Deposit/ })` matches 2 elements (strict mode) |
| `e2e/dashboard-bank-accounts.spec.ts` | loads selected bank account details and saves widget changes                             | 60 s timeout                                                                  |
| `e2e/workspace-invites.spec.ts`       | invites teammates and retries failed invitations; requires a role when no default exists | timeout / text mismatch                                                       |

The behaviour of the two `workspace-invites` cases is covered for the web app by
`packages/web/e2e/classic-port-invites.spec.ts` (invalid email, Staff preselected, failed send keeps the entry and the
retry sends once) and by `packages/server/test/ob-classic-port-accounts-invites.e2e-spec.ts` (bulk invite reports
the failed address beside the sent one); see `design/m8-classic-e2e-port.md`. The classic rows stay until the root
`e2e/` specs are deleted.

## CI workflows

- "Generate OpenAPI SDK Types" fails on `main` at its "Create Pull Request" step. The repository does not allow
  GitHub Actions to create pull requests. This is a repository setting, not a code regression, and it is left as
  is on purpose. Ignore this failure when watching `main`.

## Engine behaviours to replace (from `GAP_ANALYSIS.md`)

- Voided documents are not flagged in the engine list/detail responses yet; read `GET /api/voids` (A1 follow-up for the web app).
- Converting an estimate to an invoice never marks the estimate as converted (roadmap B2).
- Unknown request fields are dropped silently. Class/location (tracking categories) on document lines are now
  declared and kept (A2); other unknown fields are still dropped.
- Class/Location report filters (A2): A/R and A/P aging filtered by Class count a mixed-class invoice or bill in
  full under each of its classes (exact for Location). Non-ledger reports (sales/purchases by item, inventory
  reports) ignore `class_ids`, `location_ids` and the other dimension params and return unfiltered numbers.
- "Not found" returns HTTP 400 with a typed error, not 404. The web client must handle this.
- Invoice discount and tax are in the wrong order for QuickBooks parity. The engine taxes each line on its
  pre-discount amount and computes total = subtotal - discount + tax. QuickBooks applies the discount before tax,
  and so does the web app's live totals preview (`packages/web/src/lib/money.ts`, `computeInvoiceTotals`). With a
  discount, the engine's posted tax and total come out higher than the preview. The engine must apply the
  discount before tax. Fix this when Milestone 3 wires invoices to the API. The same holds for a **line** discount:
  upstream `ItemEntry.taxAmount` taxes `quantity x rate`, not the amount after the line discount, so a discounted
  taxed line overstates its tax. Since P4a, sales receipts and credit memos inherit this from invoices (checked in
  P4b). The fix is an upstream `ItemEntry` getter shared by every sales and purchase form, and changes the GL of
  existing discounted taxed lines when they are rewritten, so it needs its own change with a data note.
- Cash basis ignores unapplied payments. The engine's cash-basis rows for a payment received debit the deposit
  account only for the part applied to invoices (`PaymentReceivedCashGL`), so the unapplied part (customer credit,
  A5) is not in the deposit account or Undeposited Funds on cash-basis reports until it is applied. A bank deposit's
  rows are general (both bases), so on the cash basis Undeposited Funds can read negative by the unapplied amount.
  Accrual-basis reports and the A5 invariants are correct.
- Cash basis ignores customer deposit applications (B1). Applying a retainer to an invoice posts general-basis rows
  (Dr Customer Deposits / Cr A/R) and marks the invoice paid, but the engine recognises cash-basis revenue only
  from payment received rows. On cash-basis reports an invoice settled by a retainer shows no revenue, and the
  retainer stays a liability. Accrual-basis reports and the B1 invariants are correct.
- Customer deposits (B1) are base currency only, can't be edited (void and re-enter), and applications don't show
  in the engine's invoice "payments" tab (they are listed by `GET /api/ob/customer-deposit-allocations?invoice_id=`).
- B1 review follow-ups (not yet fixed):
  - `GET /ob/customer-deposits?only_open=true` filters open deposits in memory after the query. The web Deposits
    list loads only page 1 (up to 200 deposits).
  - An engine payment received that races a deposit application can over-pay the invoice. B1 locks the invoice
    row, but the engine's payment path doesn't, so both can pass their due-amount checks.
  - Applying a deposit is checked against customer-deposit permissions only. It may also need the SaleInvoice edit
    permission, because it changes the invoice's paid amount.
  - A1 invoice void: an invoice with a live deposit application can't be voided, because B1 raises its paid amount.
    The message says "Void the payments first", not "void the deposit application first". There is no live test.
  - Concurrency coverage is partial. The live invariants fire 4 parallel first deposits in a fresh org and check
    that all succeed and exactly one Customer Deposits account exists. Unit tests cover the named lock's retryable
    `CUSTOMER_DEPOSIT_BUSY` (409) and the deadlock retry. Still untested: an engine payment racing a deposit
    application on the same invoice (see above). The row locks on deposits and invoices for apply, refund and void
    only run serially in the invariants and have no parallel test.
  - Fixed 2026-12-13: concurrent first deposits returned 500 `ER_LOCK_DEADLOCK` or 404 `CUSTOMER_DEPOSIT_NOT_FOUND`.
    Concurrent deposit transactions deadlocked in the engine's GL balance updates (`ACCOUNTS` vs `CONTACTS` rows).
    The engine's `async.queue` in `LedgetAccountStorage`/`LedgerContactStorage` swallowed the deadlock, so the
    request carried on in a transaction InnoDB had already rolled back, and the re-read found no deposit (404). Both
    queues are now sequential loops that reject (the git history). B1 now creates and commits the default account
    before the deposit transaction opens, under the named lock. Each deposit transaction locks its account and customer
    rows first, in id order. A remaining deadlock or lock wait timeout re-runs the transaction (3 attempts in all),
    then becomes 409 `CUSTOMER_DEPOSIT_BUSY`.
  - Lock order differs from the engine's Payment Received. A deposit locks its account rows, then the customer row.
    The engine's payment takes a foreign-key share lock on the contact first, then updates the bank account balance.
    The two can deadlock against each other. If the deposit loses, it retries (above). If the engine request loses,
    it now gets a clean error (the sequential balance updates reject instead of carrying on in a rolled-back
    transaction), and the user has to resubmit. Later fix: align the engine's lock order (lock the contact and
    account rows up front, in the same order as B1).
  - Fixed 2026-12-13: seven or more simultaneous first deposits could starve the tenant pool (max 7). Waiters on
    the named lock each pinned a connection while the lock holder's account queries needed another. The holder now
    runs the re-read and insert on the same pinned connection that holds the lock, commits, then releases the lock.
  - `RELEASE_LOCK` runs in a `finally` block, so an error there can hide the original error from the deposit
    transaction. Log or suppress the release error and rethrow the original.
  - The B1 invoice view should show a "Deposit applied" line for each deposit application.
- The engine should round line amounts to cents (QuickBooks does). It stores qty × rate unrounded
  (`DECIMAL(13,3)`), so 3 × 0.125 leaves 0.375 due. The web app shows 0.38, and a payment of 0.38 is rejected as
  more than the balance. For now the invoice and bill item grids warn ("Fraction of a cent") on such lines.
- Year-end roll (B4) applies to the Balance Sheet only. The trial balance and general ledger still show income and
  expense accounts with their full history and Retained Earnings without earlier years' profit (QuickBooks rolls
  the trial balance too). The `ob/YearEnd` hook can be reused in `TrialBalanceSheetRepository`. The engine's
  default report dates (no dates sent) are still calendar-year based; the web app always sends dates.
- The Accounting settings section (B4) lives at `/settings/accounting` until the Account and settings screen
  (M3 slice 3) embeds `AccountingSettingsSection` in its Advanced tab; there is no gear-menu link yet.
  The C3 report centre should pass the company start month (`ds().fiscalYear()`) to its period presets.
- A user's name change (`PUT /api/users/:id`, M8 P5 E5) updates this company's user row and the system user, but
  not the same person's user rows in their other companies, so those companies keep showing the old name.
- Invoice item cost scheduling (`SaleInvoices/SalesInvoicesCost.ts`, `getMaxDateInventoryTransactions`) passes the
  latest transaction date per item in a batch, so a batch with older and newer dates for one item starts the
  cost recompute from the newer date. Follow-up: pass the earliest date per item.
- **Foreign invoice A/R can keep one minor unit after a write-off (P9b, Team Sales).** The invoice's own GL lines
  are float products (`totalLocal`). An unpaid invoice whose total x rate falls on a rounding edge used to clear to
  zero on write-off (two float errors cancelled) and now leaves one minor unit on A/R (foreign); a paid one already
  left it. Fix: post the invoice's A/R line as `homeCents(total, rate)` and split the income lines with
  `homeCentsAllocation`. See `design/m8-p9-small-items.md`.
  The same minor unit can remain after a partial payment and a foreign write-off: the write-off posts
  `homeCents(remaining due, rate)` and the re-posted final payment takes `homeCents(total, rate)` minus that, so
  both settle against the exact total while the invoice's A/R line is the float product. The write-off does not
  absorb the difference itself, because the final-payment rule (`ob/Fx/fx-settlement.ts`, re-posted by
  `FxSiblingPayments`) already adjusts after a write-off and the cent would be moved twice. The e2e test
  (`gl-sales.e2e-spec.ts`, 9-decimal rate write-off) and `fx_p9b_writeoff_exact_check` allow 0.01 home on A/R until
  the invoice fix lands; tighten both back to 0.00 then.

## B4 year-end close (B4b)

- The Balance Sheet filtered by branch still needs year-end close coverage, plus an invariant on
  `/ob/year-end/equity?branchesIds=`.
- Changing the fiscal start month should return a server-side warning (it moves every closed year boundary).
- No test checks that the YearEnd cache is isolated per organization.

## Platform follow-ups

- **Idempotency-Key can starve the tenant connection pool (Milestone 8).** Pre-existing in the engine; noted while
  building A6. The Idempotency interceptor wraps the whole handler in a transaction that holds a pooled connection,
  and the engine's create services then validate on other pooled connections before opening their own
  transaction. The tenant pool has 7 connections (`TenancyDB.module.ts`), so roughly 7+ parallel idempotent creates
  can deadlock on the pool until the proxy times out (504). It affects every `@Idempotent()` route (the 9 upstream
  ones plus customer, vendor, item and estimate create from A6). Upsert routes do not use the idempotency
  transaction. Fix options: run validations inside the transaction, size the pool, or record the idempotency result
  in a separate short transaction.
- **Parallel engine edits of one record can starve the tenant pool (Milestone 8).** Pre-existing in the engine;
  found while load-testing A6. Each edit holds its transaction connection while it waits on the row lock, and the
  lock holder may need another pooled connection, so about 7+ simultaneous edits of the same record (for example
  `PUT /customers/:id`) can wedge the 7-connection pool (`KnexTimeoutError`, then 504s). A6 upserts avoid this with
  a per-organization in-process gate of 3 (`modules/ob/Integrations/UpsertGate.ts`); plain engine routes have no
  such gate. Fix with the Idempotency-Key item above (pool sizing, validations inside the transaction, or a
  general per-tenant write gate).
- **The A6 upsert gate is per process.** `UpsertGate.ts` allows 3 concurrent engine creates/edits per organization
  in each server process, so with N replicas the real cap is 3 x N against each tenant's 7-connection pool. Size the
  pool, or move the gate to Redis, before running more than two server replicas. Requests queued longer than 30 s get
  a retryable `503 UPSERT_BUSY`.
- **Workspace totals can count a ledger change twice (ClickHouse only, off by default).** A sync job that was queued
  before a rebuild of the company's ledger analytics, but runs after it, adds amounts that the rebuild already read
  from the books. The totals in the workspace list are then too high or too low until the next nightly rebuild
  (03:00). The books are not affected.
- **CI runs only in UTC.** Add an optional CI job with a non-UTC `TZ`, or pin `timezoneId` in
  `packages/web/playwright.config.ts`, so date-boundary bugs show up.

## M1/M2 QuickBooks migration (CSV import, opening balances)

- **Accepted risk: XLSX upload size cap.** XLSX upload parsing can be pushed past the size cap via zip header
  differentials (local header vs central directory). Only authenticated users with import permission can upload.
  Uploads are capped at 10 MB, every zip entry is inflated with a running 100 MB cap, and sheets are read with a
  row cap. Follow-up (Milestone 8): parse uploads in a `worker_thread` with `resourceLimits`
  (`maxOldGenerationSizeMb`) and a timeout.
- Open-item reports: credit memos, payments and vendor credits are rejected per row (not imported). Mid-year
  conversions do not post year-to-date income/expense. Inventory quantities on hand, vendor terms and
  multi-currency are not imported. See `docs/evenbooks/design/m1-csv-import.md`, "Known gaps".
- Account names must be unique in the engine, so QuickBooks sub-accounts that share a leaf name under different
  parents (for example `Utilities:Gas` and `Vehicle:Gas`) are rejected (`ACCOUNT_NAME_EXISTS`) and need renaming.
- **Cached account and contact balance drift (engine): fixed.** `accounts.amount` and `contacts.balance` were signed by
  the normal side hard-coded on each GL line, while the revert on edit uses the account's own side. A bill line on
  Opening Balance Equity was therefore added instead of subtracted, and each edit drifted the balance by twice the line
  amount. Both caches now use the account's side and round as the ledger stores amounts (`ob/CachedBalances`). Tenant
  migration `20261231120200_ob_recompute_cached_balances` corrects existing balances from the ledger. When it can't
  tell the base currency, it leaves a balance it can't decide as it is and logs its id. The invariants compare both
  caches with the trial balance and the contact summaries (checks `CB` and `M1/M2 cached`). Reports were never affected.
- **M3 tie-out follow-ups.** (1) No link from the end of the import flow to `/tie-out` yet, because the web app has
  no `/import` route; add it when the import screens land. (2) The XLSX parser reads nesting from leading spaces
  only; QuickBooks cell indent styles are ignored (follow M1's `QboSheet`). (3) Trial balance and balance sheet drill-down
  links go to the chart of accounts (there is no account register page yet), A/P aging lines have no link, and A/R
  lines go to the customer page; repoint `features/tie-out/drillDown.ts` when the C3 report-centre routes exist.
  (4) A P&L tie-out for a period starting on or before the M2 conversion date cannot tie (no year-to-date income or
  expense is posted); the screen and the result only warn, they do not block the run. See
  `docs/evenbooks/design/m3-tie-out.md`, "Decisions". (5) Leaf-name matching can pair a QuickBooks line with an
  Evenbooks account of the same leaf name under a different parent; match on the full path first and only fall back
  to the leaf when it is unique. (6) External-id matching does not normalise whitespace (doubled or non-breaking
  spaces in a QuickBooks name miss the M1 link). (7) The upload extension check is skipped when the file has no
  name (JSON `content` without `file_name`). (8) No Playwright test covers `/tie-out` yet (unit and e2e API tests
  only). (9) There is no UI to clear a saved hand mapping; the API clears one when the mapping is sent without an
  id.
- **More M3 tie-out follow-ups.**
  - Add a controller test that view-only users can list, get and export tie-out runs, and a positive `createRun` test.
  - Truncate the stored `title` and the `TIEOUT_REPORT_TYPE_MISMATCH` message text (`titleProbe`) to the cell cap.
  - An aging export with no open items may have no TOTAL row; handle it as zero rather than a parse failure.
  - A heading of 495-500 characters passes the 500-character cell cap, but its "Total for ..." row goes over it. Add
    a test at the exact limit.
  - On files without a header block, the report-type sniff can read data rows. Limit it to the rows above the first
    row that holds a number.
- **Aging ignored the as-of date (fixed).** A/R and A/P aging, Open Invoices / Unpaid Bills and customer statements
  now show balances and buckets as of the chosen date (`modules/ob/Aging/openDocumentsAsOf.ts`). Limits:
  - The aging summaries also count open credits and journal lines, each in the column of its own date, so their total is
    the accrual A/R or A/P balance (`modules/ob/Aging/agingLedgerItems.ts`). Aging Detail, Open Invoices, Unpaid Bills and
    Collections list documents only. With a branch, class or location filter an item counts when its own transaction
    matches; a payment settles invoices of other branches too, so such a total can differ from the filtered balance sheet.
  - A credit application has no date of its own, so it counts from the credit's date.
  - Foreign currency: a revaluation and its reversal cancel out per run and contact once both are in the period. The
    exchange differences of a fully settled document's payments and credits are netted; what no payment took up is in
    the column of the last settlement.
  - Rounding under a cent is kept, so the total equals the ledger. A contact row under half a cent is hidden with
    "non-zero only" but still counts in the total, so the shown rows can add up to a cent less or more.
  - Invoices and bills whose remaining balance is only tax (or adjustment) are now listed; they were missing before,
    also as of today, because the old filter compared settlements with the pre-tax subtotal.
  - A statement still shows a payment's unapplied credit after it was returned by an online refund (open).
  - A voided invoice or bill leaves every back-dated report, aging and balance sheet alike, because the void removes its
    ledger rows; a report dated before the void no longer shows it. Both agree with each other (checked by the invariants).
  - Not checked: foreign-currency expenses and credits (not on main), and an online refund after the as-of date (needs a
    live payment provider).

## B4 recurring transactions

- **Rare duplicate after a crash when the created event is missing.** Normally the run row is written by the
  type's created-event subscriber inside the engine's own transaction, so an occurrence is generated exactly once.
  If the engine commits without firing that event, `EngineTxnCreator` writes the run row right after the commit.
  A server crash in that gap leaves a posted transaction with no run row, and the next scan generates that one
  occurrence again. Void the extra transaction if it happens.
- **Make recurring is on the invoice, bill and expense forms only.** The API already accepts templates for check,
  sales receipt, estimate, credit memo, vendor credit, journal entry and transfer; the action is added to each of
  those forms when the web app builds it.
- The processor spec should assert that a `userId` in the job payload is ignored (the template creator is used).
- Add an integration test for the creator gate (only a user who can create the transaction type can own the template).
- `viewable()` needs a guard for an unknown `txnType`.
- The recurring row in the git history is out of date order; move it to its place.

## M7a online payments

- Public share tokens (B2 estimate links, M7 invoice links) are stored raw in `payment_links.link_id`. Hash them at
  rest (SHA-256) in the M8 security review; "copy link again" would then have to rotate the token.
- Online pay is base-currency only (`PORTAL_CURRENCY_UNSUPPORTED`); foreign-currency invoices need an exchange-rate
  and FX gain/loss rule first (design Q2).
- Refunds (M7c): a deposited payment's refund is flagged `refund_deposited` and left for the user (Q3 default);
  see the M7c section below.
- M7a review follow-ups fixed in M7b: share links are revoked when an invoice is voided or deleted
  (and portal links when a customer is deactivated or deleted); the `pending` update has a
  `whereIn('status', ['created'])` guard; a failed "mark intent failed" patch no longer hides the original
  checkout error; `isEngineRefusal` follows `cause`; `flagPostingFailure` reports `ignored` (and records it on
  the event) for an intent that already succeeded. Tests cover these paths.
- Still open from the M7a review:
  - Before the unique index on `payment_links.link_id` reaches production, check existing data for duplicate
    `link_id` values so the migration does not fail.

## M7.2 projects and time (engine)

- **Projects from a QuickBooks import:** QuickBooks projects arrive as sub-customers. Mapping them to `projects` rows
  under the parent customer is a follow-up for the M1 importer (design note decision 5).
- **Cash-basis project profitability:** payment GL rows carry no project, so project income is exact on the accrual
  basis only.
- **Shared billable drawer:** time is billed through `time_activity_ids` on the B3 invoice wrapper until Core's
  `ob_billable_charges` table and drawer land; then time adds `source_type = 'time'`.

## M7-3b billable expenses

- **Mixed project tags in the invoice drawer:** the web invoice form has no project picker. Picking one billable
  expense tagged with a project and one untagged expense is refused with `TIME_PROJECTS_MIXED`, and the user can't
  resolve it from the form. This follows the agreed shared time rule (AR3a). Follow-up, to agree with Team Banking:
  a project picker on the invoice, or a rule that untagged items fall in with the single tagged project.
- **Time-only wording:** the `TIME_PROJECT_MISMATCH` and `TIME_PROJECTS_MIXED` messages (Banking's `time.utils.ts`)
  mention only time entries, even on an invoice that pulls only billable charges.
- **Invoice Markup lines without entry ids (pre-existing):** bills and expenses now carry entry ids on edit (M7-3c:
  `EditBillEntryDto` / `EditExpenseCategoryDto`, sent by the web), but invoices don't: the web sends no invoice entry
  ids and `ItemEntryDto` has no `id`, so the server can't tell which invoice line was removed. Deleting one of two
  Markup lines with the same description but different accounts gives the remaining line the wrong account. Fix: the
  same pattern on the invoice edit DTO and web invoice form (an upstream file: add a note in the commit message).
- **e2e leaves the setting on:** the `ob-billables` e2e spec turns the billable expenses feature setting on and does
  not turn it off afterwards, so later specs on the same tenant run with it on.

## Ops

- **G38 file import, out of scope (slice 3, 2026-12-15):** two imports (or an import and the journal form) creating
  journals without a number at the same moment can both read the same next auto-number; the second create then
  fails or falls back to its `IMP-` number. The engine's own journal form has the same race. Foreign-currency
  payments, bill payments and credits are not handled by the importer (no exchange rate column; amounts are taken
  as the contact's currency). Applying a vendor prepayment (a bill payment's unapplied part) to a later bill has no
  dedicated screen: edit the bill payment and add the bill. On the cash basis a bill payment's unapplied part, like
  a payment received's, is not posted until applied.

- **Mail server down crashed the API** (fixed 2026-12-14): the user-invite mail was sent without `await`, so an SMTP
  error (`ECONNREFUSED 127.0.0.1:587`) was an unhandled rejection that restarted the server. It now fails the
  `SendInviteUserMail` job and is logged. A failed invite mail is not retried or shown in the UI: resend the invite.
- **Web Playwright tests (`.github/workflows/web-e2e.yml`) quarantined or watched specs** (2026-12-14):
  - `packages/web/e2e/reports.spec.ts` › "report viewer: drill-downs, class filter and saved customization"
    (`test.fixme`): the report page throws `Cannot read properties of undefined (reading 'report_type')`.
  - `packages/web/e2e/sales.spec.ts` › "customer → invoice → receive payment against the engine" hit the 5-minute
    test timeout on the busy shared dev stack (slot 1). It is not quarantined: check its first CI run on a fresh engine.

## M7.4b bill approvals (accepted risks, 2026-12-14)

- **No trusted server exchange rate.** The approval threshold uses the larger of the bill-currency total and the base
  total. A small client rate can no longer hide a bill, but a bill in a currency worth more than the base currency can
  still be understated by sending a rate near 1. Fix later with a stored org rate and a tolerance check.
- **Bills in weaker currencies (e.g. JPY) reach the threshold sooner**, because the bill-currency total acts as a floor.
  This is the conservative direction.
- **Middle editors can approve.** The creator (first `created` audit row), the last editor and the submitter are refused,
  but someone who edited the bill in between is not tracked. Bills created before audit logging only check the last
  editor and the submitter.
- **Old approvals recorded at a small rate now fail the base check**, so those bills need re-approval (the safe
  direction).
- **Follow-ups:** `onOpening` doesn't call `assertApprovalAmount` (it would give a clearer error only); a recurring run
  of an oversized draft template now fails with AMOUNT_INVALID instead of saving a draft.

## M7c Stripe adapter and refunds

- Processing fees and partial refunds: closed by M7d (see the M7d section below).
- Refunds made in the Stripe dashboard: M7d settles them through the payment intent route, but only for payments
  settled after M7d (see below). Charge disputes (`charge.dispute.*`) are not handled.
- A deposited payment's refund (Q3) is flagged, never voided. The user decides what to post (a refund receipt or a
  journal entry). Revisit with an accounting rule once Q3 is decided.
- A refund whose A1 void is refused (closed period, reconciled payment) is flagged `refund_void_failed`; the money
  has gone back, so the user must post the reversal in an open period.
- A pending refund that Stripe later fails or cancels (`refund.failed`, or a refund update with status `failed` or
  `canceled`) puts the intent back to `succeeded`, flagged `refund_failed`; the books were never touched and the user
  can ask for the refund again. Each refund request uses its own Stripe idempotency key, so a new request after a
  refusal is not answered with the stored refusal.
- A refund Stripe refuses at once (create-refund returns `failed` or `canceled`, or errors) also puts the intent back
  to `succeeded`, flagged `refund_failed`.
- A `refund.failed` webhook for a refund requested **before M7d** (no `ob_payment_refunds` row) that arrives while
  its Stripe refund id is not saved yet is still answered 409 until the id is saved. Refunds requested since M7d carry
  `ob_refund_attempt` metadata and are matched by it, so this no longer applies to them.
- An ambiguous network error on create-refund (a timeout after Stripe may have accepted it) releases the intent as if
  refused. A late `refund.succeeded` still voids the payment correctly, but if the user asks for the refund again in
  between, the new request uses a new idempotency key and could refund the customer twice at Stripe. Follow-up:
  look the refund up at Stripe (by the attempt's idempotency key or metadata) before releasing on a non-refusal error.
- Stripe webhooks: point one Stripe endpoint at `/api/ob/payments/webhooks/stripe` with the events
  `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
  `checkout.session.expired`, `refund.created`, `refund.updated`, `refund.failed` and `charge.refund.updated`. Its signing secret is
  `STRIPE_PAYMENT_WEBHOOKS_SECRET`, shared with the upstream `/api/webhooks/stripe` endpoint (one secret per install).
- No live Stripe test yet: the adapter is unit-tested against signed fixture events and mocked API calls only.
  Running it against a Stripe sandbox needs keys from a human.
- The Settings -> Payments page should show Stripe as "not configured" when its keys are missing (the settings API
  already lists it with `enabled: false`).

## Invitations that were pending during an upgrade from Bigcapital

- System migration `20260320000002` made every user row a member of its company, with the role `owner`. On an older
  database that includes people who were invited and had not accepted yet, so they count as accepted. Their invitation
  link no longer works, and cancelling the invitation is refused (`OWNER_CANNOT_BE_REMOVED`).
- Remedy, once, after the upgrade: back up, then run this against the system database. It removes the membership of
  accounts that never accepted and have no password and no Google link. They are pending again, and the invitation can
  be accepted, resent or cancelled as usual.

  ```sql
  DELETE USER_TENANTS FROM USER_TENANTS
  JOIN USERS ON USERS.ID = USER_TENANTS.USER_ID
  WHERE USERS.INVITE_ACCEPTED_AT IS NULL AND USERS.PASSWORD IS NULL AND USERS.GOOGLE_ID IS NULL;
  ```

## Deleting a company

- Deleting a company removes its bank connections here, but does not disconnect them at Plaid. Remove each bank
  connection before deleting the company; otherwise the item stays active at Plaid until it is removed there.

## Suspending a company

- **Before `SYSTEM_ADMIN_SUSPEND_ENABLED` is turned on:** run `scripts/evenbooks/accounting_invariants.py` against that
  server with the settings below, and see `m7_suspended_company_holds_then_posts_once` pass, not `[SKIP]`. The check
  suspends the company, sends a signed test-provider payment notice twice (both answer `held`), reactivates, and finds
  one balanced payment, the invoice paid, and a replay answering `duplicate`. It also proves the right company is
  suspended: the script's own calls must answer 403 first. It needs the test payment provider and
  `EVENBOOKS_TEST_WEBHOOK_SECRET` (the server's `OB_PAYMENTS_TEST_WEBHOOK_SECRET`), plus one way to suspend:
  `EVENBOOKS_DB_EXEC` (a command that reads SQL on stdin against the system database; it inserts and deletes the
  `ob_tenant_suspensions` row, works with the flag off, and waits for the one-minute scan to replay), or
  `EVENBOOKS_ADMIN_EMAIL`, `EVENBOOKS_ADMIN_PASSWORD` and `EVENBOOKS_ADMIN_HOST` (a system admin, with this machine in
  `SYSTEM_ADMIN_ALLOWED_IPS` and the flag on). Without them it prints `[SKIP]`, and CI does not set them.
- **Not covered by the script:** the admin path (suspend over the API) has not been run here, only the direct-row path.
  Refunds, the older Stripe checkout, closing dates and locks are covered by tests only:
  - `packages/server/test/ob-held-webhooks.e2e-spec.ts`: a held payment, a held refund (part and all of the payment)
    and a held older Stripe checkout each wait while the books are closed through today
    (`BOOKS_CLOSED_THROUGH_TODAY`), and post once, today, when the closing date is removed. The older checkout also
    waits for a lock on sales through today. All three post today when an open period (partial unlock) of the closing
    date has today; there the refund is of a part only. A held refund of a payment dated tomorrow, part or all,
    waits (`PAYMENT_DATED_IN_FUTURE`).
  - Unit tests with a set clock only (`HeldWebhookApply.service.spec.ts`): a wait that ends because the next day
    starts, the company's time zone at midnight, and an open period that is over or yet to start.
- **Live and held notices can get different days:** a live payment or refund ignores an open period of the closing date
  and is dated the first day after the closing date, also when that day is in the future. A held one uses the open period.
- **A lock on sales only moves the older Stripe checkout.** A payment from the current checkout that falls in such a lock
  is refused by the engine and flagged for review, held or live.

## M7b customer portal

- Portal view tracking is built (M7e): `ob_portal_views` and the invoice "Viewed" line. It is best effort: a beacon
  after the page rendered, scanners skipped by user agent, the company's own signed-in users not counted, but a
  scanner that runs scripts in a normal-looking browser, or a signed-out staff member, still counts. No activity panel.
- **`payment_links` unique-index pre-check (M7e review, deferred):** tokens are UUIDv4 or 256-bit random values and the
  migration is guarded, so a duplicate is not realistic. Revisit with the M8 hash-at-rest work.
- **Web "Viewed" line and voids (M7e):** the web list has no voided flag per invoice, so it hides the line for an
  invoice with a zero total (a void zeroes the amounts); a genuine zero-total sent invoice also shows no line.
- Link revocation runs in the system database, outside the tenant transaction: if a void rolls back after the
  subscriber ran, the share link stays revoked (the safe side; share again).
- The portal shows at most 500 sent invoices and 100 sent estimates per customer.
- Emailing a draft invoice (old UI or API) renders the email while the invoice is still a draft, so it goes out
  without the "View invoice" button; it is marked delivered only after sending. The new web app always saves invoices
  as sent, so it is not affected.

## M7.4e scheduled reports

- **A hidden subject or note carries over when a schedule moves to a new report** (accepted risk, 2026-12-14). Saved-report
  visibility is enforced on create, edit, list, get, pause, resume, preview, send now and scheduled runs. One path is
  left: the schedule's report becomes private to someone else, then a caller who manages that schedule switches it to a
  report they can see. `edit()` keeps the stored subject and note, which they can then read. That text was written when
  the schedule was set up (the subject defaults to the old report's name), and it goes to recipients the caller chooses.
  Follow-up: in `edit()`, when the current report isn't visible to the caller, reset the subject to the new report's
  name and the note to empty.
- **"End after n" can lose one run** if someone edits a schedule during a send and resets its counter to the value it
  already had. Fixing this needs a schedule version column (noted in `ReportScheduleRunner.service.ts`).
- **Schedule settings stay visible to every schedule manager**: each schedule's recipients, cadence and status stay
  visible to every user with schedule permission. Only report-derived fields are hidden. This is an accepted design
  trade-off.

## M7d processing fees and partial refunds (engine)

- **Refund documents cannot be voided.** The money has left the provider; a mistake is corrected with a journal
  entry. A Payment Received with a refund document cannot be voided, edited or deleted ("This payment has refunds
  recorded against it."), so A5 "apply customer credit" on such a payment is refused too.
- **Refunds of deposited payments (Q3)** post nothing (full or partial): the refund row is `kind = 'none'`, the
  intent is flagged `refund_deposited`, `refunded_amount` still counts it. The user records it by hand.
- **Closed period on a full refund:** a first full refund whose A1 void is refused (closed period, reconciled) keeps
  the M7c `refund_void_failed` flag; no refund document is posted instead.
- **Invoice vs payment lines:** a partial refund lowers the invoice's `payment_amount` by the refund's applied part but
  leaves the Payment Received line as it was (the payment is never edited). The engine's invoice "payments" list
  still shows the full line; the refund document and `GET /ob/payments/intents/:id/refunds` show what went back.
- **Customer credit applied elsewhere:** refunds take the payment's unapplied credit first. If A5 already applied that
  credit to another invoice and the rest exceeds this invoice's line, the refund posts nothing and is flagged
  `refund_credit_used`.
- **Dashboard refunds of payments settled before M7d** are still ignored: those payments have no Stripe
  `payment_intent` route row. Payments settled since M7d get it from `checkout.session.*` events.
- **Fee account:** fees post only when the deposit account is not Undeposited Funds (there they stay the user's
  negative line on the A5 bank deposit; a pre-filled fee line is a follow-up). Unset `fee_account_id` creates an
  expense account "Payment processing fees" on first use. A fee the engine refuses leaves `fee_status = 'failed'` and
  is retried by the next delivery of the payment webhook.
- **Stripe `lookupFee`** (balance transaction via the Checkout Session) is unit-tested against fixtures only; it has
  not run against a Stripe sandbox. If Stripe has not created the balance transaction yet when the payment webhook
  arrives, the fee is `unknown` until a redelivery.
- **Web Refund action** (Sales transactions and the customer's transaction list): there is no Payment Received detail
  screen, so the action sits on the payment row. Since M7e a processing fee is voided from the Refund dialog or the
  payment row's "Processing fee" action (`PaymentFeeDialog`); the fee void now refuses a reconciled or bank-matched fee
  and honours the closing date / transactions lock like an A1 void. The row action lists fees of the newest 200
  online payments only.
- **M7e review, deferred (test debt or minor):** M7c 409-then-success redelivery has no e2e (unit specs cover it); no
  refund concurrency test (`claim()` locks the intent); the test-provider fail plus id-save failure 409 needs a DB
  write failure and only the test provider; `?refundable=true` is capped at 200 (older rows lose the Refund button);
  `centsToDecimal` assumes 2 decimals (online pay is base-currency only; fix with multi-currency pay). D6: no refund
  document is posted when the A1 void of a full refund is refused; it stays flagged `refund_void_failed` (orchestrator
  decision pending).
- **Test checkout `/:ref/provider-refund` needs no login:** the public test-checkout endpoint
  `POST /api/ob/payments/test-checkout/:ref/provider-refund` simulates a refund made at the provider and posts it with
  no sign-in. It exists only while the test payment provider is on; with `OB_PAYMENTS_TEST_PROVIDER_ALLOW_PROD=true`
  it is reachable on a production build too. Use the test provider for demos and tests only; never enable it in
  production.

## M3 tie-out: cent rounding

- The engine keeps balances to a tenth of a cent (`decimal(13,3)`), but a QuickBooks export shows whole cents. An
  inventory or currency balance can therefore carry a fraction of a cent that QuickBooks never shows.
- Before comparing, the tie-out rounds each engine amount to the cent, half to even (`TieOut/money.ts`). Nobody has
  checked that this matches how QuickBooks rounds, so a half-cent balance may show a one-cent difference against
  a real export.
- Follow-up: tie out a real QuickBooks export that has half-cent balances and confirm (or change) the rounding rule.
- The `ob-tie-out` e2e spec shares the e2e company with every other spec. Inventory cost jobs that earlier
  specs queue run 10 s later and rewrite Inventory Asset. One landed between the spec reading the trial balance
  and running the tie-out, and failed main once (run 49310906222, Inventory Asset 72454.95 vs 72454.94). The spec
  now waits until the inventory ledger queues are empty before each test (2026-12-14).
- Follow-up: give the tie-out spec its own company. Since 2026-12-14 a Jest e2e run can build a fresh
  organization (tenant migrations load with the runtime's own extension, `TenancyDB.module.ts`).

## C1u: bulk uncategorize partial refusals

- The upstream bulk uncategorize route (`DELETE /banking/categorize/bulk`) answers 200 even when some lines are
  refused (for example a reconciled line). Each line stays all-or-nothing: a refused line keeps its transaction
  and stays categorized, the others are undone. The response does not say which lines were refused.
- Follow-up: report refused lines in the bulk response, or refuse the whole batch.
