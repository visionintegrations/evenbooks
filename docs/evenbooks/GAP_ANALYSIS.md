# Evenbooks engine: gap analysis against the feature catalogue

*Written 2026-12-12 against `phase0/foundation` (upstream Bigcapital `e4ecd9f4a`). Companion to `API_INVENTORY.md`, which
documents the endpoints cited here.*

**Method.** One row per item in the "Feature catalogue" of `docs/evenbooks/BUILD_PROMPT.md` (plus four rows the catalogue
implies through its UX, integration and engineering rules, marked X). Evidence is code, the committed OpenAPI spec, or a
call against the local stack (**[live]**, throwaway organizations created 2026-12-12). Code paths are relative to
`packages/server/src/` unless they start with `shared/`, `docs/` or `scripts/`.

**Verdicts.** *yes* = usable as is through the API · *partial* = exists but misses something a QuickBooks Online user
relies on · *no* = absent.
**Priority.** P0 = needed before a QuickBooks Online user can switch (matches the Phase 4/5 list in `PLAN.md`) · P1 = soon
after switching (Phase 6) · P2 = later · P3 = nice to have.
**Size** (engine work only, not UI). S ≤ 3 days · M ≈ 1-2 weeks · L ≈ 2-4 weeks · XL > 1 month.

## Summary

| Verdict | Count |
|---|---|
| yes | 11 |
| partial | 39 |
| no | 26 |
| **Total rows** | **76** (72 catalogue items + 4 implied rows X1-X4) |

Priorities across the 76 rows: P0 24, P1 29, P2 14, none 9 (complete, marked "—"). Some "yes" rows still carry a small P1/P2 follow-up.

**P0 gaps (24):** C2 account detail types · C4 recurring for every type · C5 class + location dimensions · C6
closing-date password · C10 year-end / retained-earnings tie-out · S1 customer terms + sub-customers · S2 estimate
acceptance and conversion bug · S3 progress invoicing · S4 deposits/retainers · S7 delayed charges/credits · S10
statements · S11 customer portal · B2 split in For Review · B5 undeposited funds + bank deposits · T1 tax agencies/combined
rates · T2 tax filing + payments · R1 QuickBooks report set · R3 drill-down · M1 QuickBooks importer · M2 opening-balance
wizard · M3 tie-out report · X1 integration API (external IDs, idempotent upserts) · X2 global search · X3 void instead of
delete.

---

## Core accounting

| # | Feature | Engine has it? | Evidence | What's missing | Pri | Size |
|---|---|---|---|---|---|---|
| C1 | Double-entry general ledger | yes | `modules/Ledger/` (`LedgerStorage.service.ts`, `LedgerStorageRevert.service.ts`), table `accounts_transactions` (`database/tenant/migrations/20200104232647_create_accounts_transactions_table.ts`); trial balance nets to zero **[live]** (250.00 = 250.00) and in `scripts/evenbooks/accounting_invariants.py` | Only manual journals assert debits = credits (`modules/ManualJournals/commands/CommandManualJournalValidators.service.ts:49-52`); no generic ledger-level or DB-level balance check (see X4) | — | — |
| C2 | Chart of accounts with QuickBooks account types / detail types and sub-accounts | partial | 19 types `GET /accounts/types` **[live]**, `modules/Accounts/Accounts.constants.ts:455-630`; sub-accounts via `parent_account_id` | No detail types; type keys differ from QuickBooks (`other-current-asset` vs "Other Current Assets"; no "Other Asset", split long-term/non-current); special accounts identified by `slug` | P0 | M |
| C3 | Journal entries incl. recurring and reversing | partial | `/manual-journals`, `/manual-journal-templates`, `/recurring-journals` (`modules/EE/RecurringJournals/`, flag `recurring_journals`) | No reversing entries (auto-reverse on date) | P1 | S |
| C4 | Recurring templates for invoices, bills, expenses, journals (scheduled, reminder-only, auto-send) | partial | `/recurring-invoices` (`delivery_mode` draft/email, `modules/RecurringInvoices/`), `/recurring-journals` | No recurring bills, expenses, checks, receipts, credit memos, estimates, transfers; no "reminder" mode | P0 | M |
| C5 | Dimensions: classes, locations and tags on every line, filterable in every report | partial | Branches on document headers + `branchesIds` report filter (`modules/Branches/`); tracking categories (`modules/TrackingCategories/`, flag off by default) accepted only on manual-journal lines (`modules/ManualJournals/dtos/ManualJournal.dto.ts`); silently dropped on invoice lines **[live]** | Class on every line of every document; location per document; tags; any report filter/column by tracking category (`grep -ri tracking modules/FinancialStatements` = nothing). See risk 1 | P0 | L |
| C6 | Closing date / period lock with password override, overrides logged | partial | `/transactions-locking` lock by module group, partial unlock with reason (`modules/TransactionsLocking/`); audit event `transactionsLocking.partialUnlocked` | No password; lock/cancel not audited; QuickBooks semantics (warn vs block with password) differ | P0 | S |
| C7 | Full audit log with before/after values, viewable and exportable | partial | `/audit-logs` (`modules/EE/AuditLogs/`), 98 event handlers in `subscribers/FinancialAuditLog.subscriber.ts` | `metadata` holds a few fields (number, amount), no before/after diff; not exportable; no entries for reconciliations, settings, users, lock/unlock | P1 | M |
| C8 | Multi-currency with daily rate fetch, realized/unrealized gain/loss | partial | `currency_code` + `exchange_rate` on documents; `/currencies`; `GET /exchange-rates/latest` (on demand, `common/config/open-exchange.ts`); realized gain/loss on payments (`modules/BillPayments/commands/BillPaymentAccrualGL.ts:12`, `modules/PaymentReceived/commands/PaymentReceivedGLEntries.ts`) | No stored daily rate table feed; no unrealized gain/loss revaluation | P2 | M |
| C9 | Accrual vs cash basis toggle on every report | partial | `basis` on balance sheet, P&L, trial balance, GL, journal, cash flow, sales-tax liability, budget vs actual (`shared/sdk-ts/openapi.json`); journals carry `basis` | Not on sales-by-item, purchases-by-item, contact balance or transaction reports | P1 | S |
| C10 | Fiscal-year settings and year-end close (retained earnings roll) | partial | `fiscal_year` on organization (`PUT /organization`); balance sheet computes a net-income line (`modules/FinancialStatements/modules/BalanceSheet/BalanceSheetNetIncome.ts`) | No year-end close or closing entry; prior-year net income vs "Retained Earnings" split must be verified against QuickBooks before the tie-out | P0 | S |

## Sales / accounts receivable

| # | Feature | Engine has it? | Evidence | What's missing | Pri | Size |
|---|---|---|---|---|---|---|
| S1 | Customers + sub-customers (jobs), contacts, terms, tax exemptions, credit limit, notes, attachments | partial | `/customers` (`CreateCustomerDto`: names, addresses, notes, opening balance, currency) | Sub-customers/jobs, payment terms, tax exemption, credit limit, multiple contact persons, attachments on contacts (no matches for credit limit, payment terms or tax exempt anywhere under `modules/`) | P0 | L |
| S2 | Estimates with e-acceptance → convert to invoice | partial | `/sale-estimates` with `deliver`, `approve`, `reject` (approve requires delivered **[live]**); invoice `from_estimate_id` | No public view/accept/sign; conversion bug: `ConvertSaleEstimate.convertEstimateToInvoice` (`modules/SaleEstimates/commands/ConvetSaleEstimate.service.ts:23`) is never called, so the estimate is not marked converted **[live]** | P0 | M |
| S3 | Progress invoicing (% or line amounts against an estimate) | no | No estimate-to-invoice line linkage or invoiced-to-date tracking | Whole feature. See risk 5 | P0 | L |
| S4 | Deposits / retainers applied to the final invoice | no | `Unearned Revenue` / `Revenue Received in Advance` accounts are seeded (`database/tenant/seeds/data/accounts.ts:23,223`) but unused; a payment larger than its applications leaves an A/R credit **[live]**; a payment with no invoice is rejected `INVOICES_IDS_NOT_FOUND` **[live]** | Deposit request on acceptance, unapplied payments / credits on account, apply-to-invoice. See risk 4 | P0 | L |
| S5 | Invoices | yes | `/sale-invoices` (create/deliver/mail/PDF/write-off/share link), idempotent create **[live]** | Terms-driven due date, shipping fields, custom fields | — | — |
| S6 | Sales receipts | yes | `/sale-receipts` | — | — | — |
| S7 | Delayed charges / credits | no | — | Non-posting charge/credit documents pulled onto invoices. See risk 6 | P0 | M |
| S8 | Credit memos | yes | `/credit-notes` + `apply-invoices` | — | — | — |
| S9 | Refunds (refund receipts) | partial | `/credit-notes/{id}/refunds` | QuickBooks "Refund receipt" (refund without a prior credit memo, with item lines) needs a credit note + refund pair | P1 | S |
| S10 | Statements (balance-forward, open-item, transaction) | no | No statement module or report | Whole feature (generation, PDF, email, batch) | P0 | M |
| S11 | Customer portal (view, pay, download, accept estimates) | partial | Public invoice link + PDF + card checkout (`modules/PaymentLinks/`, `POST /sale-invoices/{id}/generate-link`) | Customer login/portal, history, estimate acceptance, statements | P0 | L |
| S12 | Online payments: card + ACH, payment links, pay-now on emails, payouts reconciled to deposits | partial | Card checkout (`modules/PaymentLinks/CreateInvoiceCheckoutSession.ts:102`, `payment_method_types: ['card']`); payment received auto-created (`modules/StripePayment/CreatePaymentReceivedStripePayment.ts`) | ACH; payout matching to bank deposits; processor fees | P1 | M |
| S13 | Automatic reminders, late fees, customizable email templates | partial | Per-document mail with editable subject/body (`GET/POST /sale-invoices/{id}/mail`), SMS notify, `modules/SaleInvoices/commands/SendSaleInvoiceMailReminderJob.ts` (manual send) | Scheduled automatic reminders; late fees | P1 | M |
| S14 | Custom invoice/estimate designs, per-organization branding | yes | `/pdf-templates` with branding state, `assign-default` (`modules/PdfTemplate/`); `PUT /organization` `logo_key`, `primary_color` | Custom fields on templates | — | — |
| S15 | Batch actions: send, print, receive multiple payments | partial | `bulk-delete` on every document; one payment can settle many invoices of one customer | Batch send/print, multi-customer receive | P2 | M |

## Purchases / accounts payable

| # | Feature | Engine has it? | Evidence | What's missing | Pri | Size |
|---|---|---|---|---|---|---|
| P1 | Vendors with 1099 eligibility, default expense account, terms | partial | `/vendors` (`CreateVendorDto`) | 1099 flag + tax ID, default expense account, terms | P1 | M |
| P2 | Purchase orders → bills (partial receipt) | no | `grep -i "purchase.?order"` = 0 hits | Whole feature (non-posting document, receive against it) | P1 | L |
| P3 | Bills | yes | `/bills` (open/draft, payments, landed cost) | — | — | — |
| P4 | Bill payments (check / ACH / card record) | yes | `/bill-payments` (`payment_account_id`, multi-bill) | Payment method field, check number | P2 | S |
| P5 | Vendor credits | yes | `/vendor-credits` + `apply-to-bills` + refunds | — | — | — |
| P6 | Expenses | yes | `/expenses` (multi-line `categories`, payee, publish) | Item lines on expenses; payee may only be a vendor | — | — |
| P7 | Checks with check printing (MICR optional) | partial | An expense from a bank account is the closest match | Check number, print queue, check layouts | P1 | M |
| P8 | Billable expenses with markup pulled onto invoices | no | Dormant columns only: `invoiced_amount` on bills/expenses, `project_ref_*` on item entries (`database/tenant/migrations/20220429121920_create_projects_table.ts:55-87`) | Billable flag + customer on expense/bill lines, markup, "add to invoice" | P1 | L |
| P9 | 1099-NEC/MISC tracking and year-end report/export | no | `grep 1099` = 0 hits | Whole feature | P1 | M |
| P10 | Approval workflow for bills over a threshold | no | — | Whole feature | P2 | M |

## Banking

| # | Feature | Engine has it? | Evidence | What's missing | Pri | Size |
|---|---|---|---|---|---|---|
| B1 | Bank/credit-card feeds via a pluggable provider; manual CSV/OFX/QFX/QBO import | partial | Provider feeds (`modules/BankingPlaid/`, off unless `bankfeed.enabled`); CSV/XLSX import of uncategorized lines (`modules/BankingTransactions/models/UncategorizedBankTransaction.meta.ts`, `modules/Import/`) | OFX/QFX/QBO file parsing; provider abstraction (one provider is hard-wired) | P1 | M |
| B2 | "For Review": match, add, transfer, split | partial | `/banking/uncategorized/*`, `/banking/categorize`, `/banking/matching/*`, `/banking/exclude/*`, `/banking/pending` | Split one bank line across accounts; "add" creates only cashflow-type transactions (no expense/receipt with payee+lines in one step) | P0 | M |
| B3 | Bank rules: conditions, auto-categorize, auto-add | partial | `/banking/rules` (fields amount/description/payee, 8 comparators, and/or; `modules/BankRules/types.ts:5-20`), recognized suggestions `/banking/recognized` | Auto-add; split rules; rules on more fields | P1 | S |
| B4 | Reconciliation: ending balance, check-off, difference to zero, report, undo | yes | `/banking/reconciliations` (draft → finish → undo, `difference`, `can_undo`), `GET /reports/reconciliation-status` | Undo is not written to the audit log | P2 | S |
| B5 | Transfers; deposits with undeposited-funds clearing account | partial | Transfers via `TransferToAccount`/`TransferFromAccount` (`modules/BankingTransactions/constants.ts:29-36`); `Undeposited Funds` account seeded as type `cash` **[live]** | Bank-deposit document grouping payments from Undeposited Funds (+ other lines, cash back); credit-card payment as its own type. See risk 3 | P0 | M |
| B6 | Receipt capture (upload/photo → OCR → match or create expense) | no | Attachments exist; no OCR | Whole feature | P2 | L |

## Products, services and inventory

| # | Feature | Engine has it? | Evidence | What's missing | Pri | Size |
|---|---|---|---|---|---|---|
| I1 | Service, non-inventory, inventory, bundle items; price levels | partial | `CreateItemDto.type` = service / non-inventory / inventory | Bundles; price levels/rules per customer | P1 | M |
| I2 | FIFO inventory, QOH, reorder points, adjustments, valuation reports | partial | Quantity on hand, reorder alerts (`modules/ItemReorderPoints/`), `/inventory-adjustments`, inventory valuation/summary/item-details reports, warehouses, batches | Costing is **weighted average only** (`modules/InventoryCost/commands/InventoryComputeCost.service.ts:82`; `TCostMethod` FIFO/LIFO in `InventoryCost.types.ts:51` is unimplemented). See risk 10 | P1 | L |
| I3 | Rental-asset register with depreciation and per-asset revenue/utilization | no | — | Whole feature (new `ob/` module) | P1 | XL |

## Projects, time and job costing

| # | Feature | Engine has it? | Evidence | What's missing | Pri | Size |
|---|---|---|---|---|---|---|
| J1 | Projects tied to customers: budget vs actual, profitability | no | Dormant schema only: `projects`, `tasks`, `times` tables and `projectId` on ledger rows, invoices, bills, expenses, items entries, journal lines (`database/tenant/migrations/20220429121920_create_projects_table.ts`); `GET /manual-journals/projects` lists names | API, service, reports. See risk 8 | P1 | L |
| J2 | Time tracking (timesheet + timer), billable time to invoices | no | Dormant `times`/`tasks` tables | Whole feature | P1 | L |
| J3 | Labor cost rates per worker | no | — | Worker/employee entity, cost rates, labor postings | P1 | M |
| J4 | Mileage tracking | no | — | Whole feature | P2 | M |

## Sales tax

| # | Feature | Engine has it? | Evidence | What's missing | Pri | Size |
|---|---|---|---|---|---|---|
| T1 | Tax agencies, rates, combined rates; taxable items and customers | partial | `/tax-rates` (`is_compound`, `is_non_recoverable`), item default sell/purchase tax rate, `tax_rate_id` per line, `is_inclusive_tax` | Agencies, combined-rate groups, customer exemption, per-line taxable flag semantics | P0 | M |
| T2 | Liability report, filing periods, record payment to agency | partial | `GET /reports/sales-tax-liability-summary` (`modules/FinancialStatements/modules/SalesTaxLiabilitySummary/`) | Filing periods, tax return lock, payment/adjustment documents | P0 | M |
| T3 | Automatic rate lookup by address | no | — | Pluggable lookup | P2 | L |

## Reporting and analytics

| # | Feature | Engine has it? | Evidence | What's missing | Pri | Size |
|---|---|---|---|---|---|---|
| R1 | Standard report set (P&L variants, BS comparative, cash flow, TB, GL, journal, transaction list, AR/AP aging summary + detail, open invoices, customer/vendor balance, sales by customer/item, expenses by vendor, inventory valuation, 1099, sales tax, audit log, reconciliation) | partial | 22 report endpoints in `/reports/*` (24 folders in `modules/FinancialStatements/modules/`); P&L by period with prior-period/prior-year comparison | P&L by class/location/customer/project; AR/AP aging **detail**; open invoices; sales by customer; expenses by vendor; transaction list (with filters); balance sheet by class; 1099 summary; audit-log report | P0 | L |
| R2 | Custom report builder; save, schedule, email | no | — | Whole feature | P1 | XL |
| R3 | Every number drills down to its transactions | partial | `general-ledger?accounts_ids[]=`, `transactions-by-reference`, `transactions-by-customers/vendors` | Report cells do not carry a drill-down query; no filtered transaction-list endpoint by account+period+dimension | P0 | M |
| R4 | Budgets (account × month × class/location/customer) and budget vs actual | partial | `/budgets` (`BudgetEntryDto`: `account_id`, `date`, `amount`), `prefill`, `GET /reports/budget-vs-actual` with `branchesIds` | Budget lines by class/location/customer | P1 | M |
| R5 | Home dashboard widgets | partial | `/dashboard/receivables`, `payables`, `cash-flow`, `net-profit`, `income-and-expenses` | Bank balance vs book, overdue invoices list, profit by project | P1 | S |
| R6 | 90-day cash-flow forecast | no | — | Whole feature | P2 | M |

## Users, security and administration

| # | Feature | Engine has it? | Evidence | What's missing | Pri | Size |
|---|---|---|---|---|---|---|
| U1 | Multi-organization with company switcher | yes | `/workspaces` (`modules/ee/Workspaces/`), one tenant DB per organization (`modules/TenantDBManager/TenantDBManager.ts:30-34`) | — | — | — |
| U2 | Roles: Admin, Standard (granular), Reports-only, Time-only, Accountant invite | partial | `/roles` + `GET /roles/permissions/schema` (25 subjects, `modules/Roles/Roles.types.ts`); seeded `admin`, `staff` (`database/tenant/seeds/core/20210810121909_seed_roles.ts`) | Seeded Reports-only / Accountant roles; accountant user type | P1 | S |
| U3 | MFA (TOTP), session management, password policy | partial | TOTP, WebAuthn/passkeys, email codes, org-enforced MFA (`modules/Auth/two-factor/`, `/organization/two-factor`); password policy (`modules/Auth/password.policy.ts`, min 10 chars) | Session list/revoke (JWTs are stateless, 1-30 day lifetime) | P1 | M |
| U4 | Attachments on every transaction and contact; document inbox | partial | `/attachments` + `attachments[]` on 10 document types (`grep -rl attachments modules/*/dtos`) | Contacts, items, bank lines; inbox; local-disk storage (object store required, `common/config/s3.ts`) | P1 | M |
| U5 | Custom fields on customers, vendors, transactions, items | no | `grep -i "custom.?field"` = 0 hits | Whole feature | P1 | L |
| U6 | Workflow automations (trigger → condition → action) | no | Only outbound webhooks | Whole feature | P2 | L |
| U7 | Full data export (CSV per entity + full backup), nightly backups with restore test | partial | `GET /export?resource=` CSV/XLSX/PDF for 17 resources (`exportable: true` in `*.meta.ts`) | Full-company JSON/SQL export; backup/restore is a deployment task | P1 | M |
| U8 | Public REST API with API keys + webhooks; OpenAPI published | partial | API keys (`/api-keys`, `bc_` prefix), webhooks with HMAC signature and delivery log (`modules/Webhooks/`), spec in `shared/sdk-ts/openapi.json` | Webhook events for expenses, journals, bank transactions, accounts; spec drifts from wire format (see `API_INVENTORY.md`) | P1 | S |

## Migration from QuickBooks

| # | Feature | Engine has it? | Evidence | What's missing | Pri | Size |
|---|---|---|---|---|---|---|
| M1 | QuickBooks Online importer (OAuth API, CSV fallback; lists, open items, history; classes, locations, tax codes, attachments) | no | Generic CSV/XLSX import for 17 resources (`modules/Import/`) is a usable building block | Whole importer (`packages/importer-qbo`), plus engine support for external IDs, voided docs, classes/locations | P0 | XL |
| M2 | Opening-balance wizard ("start fresh on date" from a trial balance) | partial | Manual journal import; customer/vendor opening balances (`PUT /customers/{id}/opening-balance`); item opening quantities via adjustments | Guided TB import, open-item import that sets A/R/A/P sub-ledgers without double counting | P0 | M |
| M3 | Tie-out validation (TB, P&L, BS, A/R, A/P) and diff report | no | Invariant checks in `scripts/evenbooks/accounting_invariants.py` are the seed | Comparison engine + report | P0 | L |

## AI assistant

| # | Feature | Engine has it? | Evidence | What's missing | Pri | Size |
|---|---|---|---|---|---|---|
| A1 | Auto-categorize bank lines with confidence | no | Rule-based recognition only (`modules/BankingTranasctionsRegonize/`) | Model-based suggestions + confidence | P2 | L |
| A2 | Natural-language report questions → report definition | partial | `/ai/chat` + `/ai/conversations` with read-only analytics tools (`modules/AiAssistant/tools/ai-tools.factory.ts`); disabled unless `ai.apiKey` is set **[live]**; hidden from the spec | Output as a saved report definition; provider currently a generic chat-completions adapter (`modules/AiAssistant/providers/ai-model.provider.ts`) | P2 | M |
| A3 | Draft invoices and follow-ups from text | no | — | Whole feature | P2 | M |
| A4 | Anomaly flags (duplicates, unusual amounts, aging) | no | — | Whole feature | P2 | M |

## Rows implied by the brief's UX, integration and engineering rules

| # | Feature | Engine has it? | Evidence | What's missing | Pri | Size |
|---|---|---|---|---|---|---|
| X1 | Integration API for the operations portal: stable external IDs, idempotent creates of customers/estimates/invoices/payments | partial | `Idempotency-Key` on 9 create routes incl. invoices and payments (`modules/Idempotency/`), replay + 409 verified **[live]** | `external_id` (unique per organization) on customers, items, estimates, invoices; idempotency on customer/estimate create; upsert-by-external-ID | P0 | M |
| X2 | Global search across all entities (left-nav search box) | no | `GET /api/search` → 404 **[live]**; `modules/Search/` is an unused model plugin | Search endpoint over contacts, documents (number, amount, memo), items, accounts | P0 | M |
| X3 | Posted entries are voided or reversed, never hard-deleted | no | `DELETE /sale-invoices/{id}` etc. delete the row and its ledger entries (`modules/SaleInvoices/commands/DeleteSaleInvoice.service.ts:157-159`); no void anywhere (`grep -ri void modules/SaleInvoices` finds only TS `Promise<void>`) | Void (zero amounts, keep document + audit) for every posting document; block hard delete once posted. See risk 9 | P0 | M |
| X4 | Every posted transaction balances (DB-level check + service assertion) | partial | Manual journals validate debits = credits; other documents build balanced entries by construction | Generic assertion in `LedgerStorage` before insert; invariant check in CI | P1 | S |

---

## Data-model fit risks

Places where a QuickBooks Online concept does not map cleanly onto the engine. "Extend" means changing upstream files
(log each in `docs/evenbooks/UPSTREAM_DIFF.md`); "new module" means `packages/server/src/modules/ob/`.

| # | QuickBooks concept | Engine model today | Why it is a risk | Recommended approach |
|---|---|---|---|---|
| 1 | **Class and Location as two separate dimensions**: class on every line, location per transaction, both filterable and usable as report columns (P&L by class / by location) | `branch_id` on document headers and ledger rows (one value per document); tracking categories (unlimited, per journal line only, no reporting) | QuickBooks books that use both will lose data on import, and "P&L by class" is a top report for event businesses. Branches also drive warehouse/numbering behaviour, so overloading them as Location has side effects | **Extend tracking categories, don't create a parallel system.** Seed two system categories (`class`, `location`) per organization; add `tracking_categories[]` to `ItemEntryDto`, expense categories and bill lines; copy to `account_transaction_tracking_categories` (already exists) from every GL writer; add `trackingCategoryIds`/`columnsBy=tracking:<id>` to report queries in a new `ob/dimensions` module that wraps the report services. Keep branches for multi-entity, not for Location |
| 2 | **Account detail types** (about 150, e.g. Bank → Checking/Savings/Money Market; Other Current Liability → Line of Credit, Payroll Liabilities) and account numbers | 19 account types, no detail type; special accounts found by `slug` | Import mapping, tax-form mapping and the chart-of-accounts screen all expect a detail type. Some QuickBooks types have no engine equivalent ("Other Asset") | **Extend `accounts`** with a nullable `detail_type` column + a static catalogue in `ob/account-detail-types` mapping each detail type to an engine `account_type`; validation lives in `ob/`. Engine logic keeps using `account_type`, so no report changes |
| 3 | **Undeposited Funds and bank deposits** (payments sit in Undeposited Funds until grouped into a deposit that matches the bank line) | Payment received posts straight to `deposit_account_id`; an `Undeposited Funds` cash account is seeded but there is no deposit document | Without deposits, bank-feed matching fails for multi-check deposits, and imported QuickBooks history (deposits referencing payments) has nowhere to land | **New module `ob/deposits`**: a deposit document (lines = payments/receipts held in Undeposited Funds + other lines, cash back) posting Dr bank / Cr Undeposited Funds; expose it as a match target in `/banking/matching` (extend `MatchedBankTransaction` reference types) |
| 4 | **Deposits / retainers, unapplied payments, credits on account** | Payments must be applied to invoices (`INVOICES_IDS_NOT_FOUND` with none); over-application leaves an untracked negative A/R; `Unearned Revenue` seeded but unused | The event-services design partner takes deposits on every booking; QuickBooks import includes unapplied payments and credit balances | **Extend payments received** to allow unapplied amounts (stored as `unapplied_amount`, posted to A/R as customer credit like QuickBooks, or to Unearned Revenue when flagged as a retainer), plus `ob/retainers` for "request deposit on estimate acceptance" and apply-later. Add an invariant: customer balance = A/R sub-ledger |
| 5 | **Progress invoicing** (invoice a % or specific lines of an estimate repeatedly; estimate shows invoiced-to-date) | Estimate ↔ invoice is a single `from_estimate_id` link, and the conversion link is not even written (bug) | Needs line-level linkage and remaining-quantity tracking that the item-entries table does not have | **New module `ob/progress-invoicing`** with an `estimate_line_invoicings` table (estimate entry id, invoice entry id, amount/qty); fix the conversion bug upstream-style in a separate small PR first |
| 6 | **Delayed charges / delayed credits** (non-posting, pulled onto the next invoice) | No non-posting sales document except estimates | Rental/event businesses log charges (damage, fuel) before invoicing; importer must carry open delayed charges | **New module `ob/delayed-charges`**: non-posting document reusing `items_entries` with a new `reference_type`; invoice create accepts `linked_delayed_charge_ids` |
| 7 | **Sub-customers / jobs** (customer hierarchy; invoice a job, roll up balances to the parent; "bill with parent") | Flat `contacts` table | Reports by customer, statements and aging all need parent roll-up; imported QuickBooks customer lists are hierarchical | **Extend `contacts`** with `parent_contact_id` + `bill_with_parent`; roll-up handled in new report wrappers. Prefer this over modelling jobs as projects |
| 8 | **Projects** (customer-tied, profitability, time, billable expenses) | Dormant upstream schema (`projects`, `tasks`, `times`, `projectId` on ledger and documents) with no module | Building alongside the dormant tables risks conflicts if upstream revives them; ignoring them wastes ready-made ledger columns | **New module `ob/projects` that adopts the existing tables and `projectId` columns** (they are already filtered in `AccountTransaction.model.ts:229`); add only what is missing (labor rates, billable flags). Check upstream activity before each sync |
| 9 | **Void vs delete** (QuickBooks voids keep the document at zero with a "Voided" memo; deletes are audited) | Hard delete of posted documents and their ledger rows; no void status | Breaks the "never hard-delete" rule and audit trail; importer cannot represent voided QuickBooks transactions; reconciled lines can disappear | **Extend each posting document** with `voided_at`/`void_reason`, a shared `ob/void` service that reverts ledger entries and zeroes amounts, and a guard that blocks `DELETE` once posted (configurable for drafts) |
| 10 | **Inventory costing** (QuickBooks Online uses FIFO) | Weighted average only | Inventory valuation and COGS will not tie out to the cent for inventory-heavy imports | Implement FIFO lots in `InventoryCost` (the lot tables exist: `StoreInventortyLotsCost.service.ts`) behind an organization setting; until then, import inventory history as journals and start average cost on the cut-over date |
| 11 | **Payment terms** (Net 15/30, due date from terms, early-payment discount) | No terms entity; `due_date` is required input | Every QuickBooks invoice and bill references a term; aging and reminders depend on it | **New `ob/terms` module** (terms table, default per customer/vendor via a contact extension column) that computes `due_date` before the upstream create service runs |
| 12 | **Sales-tax model** (agencies, combined rates, customer taxability, filing periods, tax payments) | Flat tax rates on lines, liability summary report | Multi-jurisdiction rates and agency payments cannot be represented; import of tax codes loses structure | **New module `ob/sales-tax`** owning agencies, rate groups (pointing to existing `tax_rates`) and returns/payments; keep line-level `tax_rate_id` as the posting primitive |
| 13 | **Document status vocabulary** (QuickBooks: Draft? no; Open, Overdue, Paid, Partially paid, Deposited, Voided, Pending, Accepted, Closed, Converted) | Derived booleans (`is_delivered`, `is_overdue`, `is_fully_paid`…), no single status | Lists and filters in the new UI need one status column per document; "Deposited" and "Voided" have no engine equivalent | Compute a `status` field in the web app's API layer (or an `ob/` read model) from the booleans; add Voided/Deposited once risks 3 and 9 land |
| 14 | **Money precision on the wire and in storage** | JSON floats; storage mixes `DECIMAL(13,3)`, `(15,5)`, `(10,2)` and knex default `(8,2)` (`20240619133733_create_matched_bank_transactions_table.ts`) | Floating-point drift in the client; amounts above 999,999.99 truncate in `(8,2)` columns; discounts capped at `(10,2)` | Treat amounts as decimal strings in `packages/web` (e.g. decimal library); widen remaining `(8,2)`/`(10,2)` money columns in one logged migration; add an invariant that sums report totals as decimals |
| 15 | **Year-end and Retained Earnings** | Balance sheet computes net income on the fly; no closing entry | QuickBooks shows prior-year earnings in "Retained Earnings" and current-year in "Net Income"; a mismatch breaks the balance-sheet tie-out even when totals agree | Verify the engine's split against a QuickBooks sample in Phase 5; if it differs, add a presentation layer in `ob/` rather than posting closing entries |
| 16 | **External identity** for imported and integrated records (QuickBooks `Id`/`SyncToken`, operations-portal IDs) | No external ID columns; numbering is engine-generated | Re-running an import or a portal push creates duplicates | **New `ob/external-refs` table** (`entity_type`, `entity_id`, `source`, `external_id`, unique per organization) plus upsert endpoints; avoids touching every upstream table |

**Top three by impact on switching:** (1) Class + Location dimensions (risk 1), because they touch every line, every GL
writer and every report; (2) void-instead-of-delete (risk 9), because it changes the lifecycle of every posting document
and is a non-negotiable rule in `AGENTS.md`; (3) the cash-application model: undeposited funds, bank deposits and
deposits/retainers (risks 3 and 4), because it is how both design partners get paid and how bank-feed matching works.
