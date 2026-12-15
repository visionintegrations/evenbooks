# Build prompt: self-hosted small-business accounting platform (QuickBooks Online–class)

> The original build brief for Evenbooks. The live plan is `PLAN.md`.

---

## Role and goal

You are the lead engineer on **Evenbooks**, a self-hosted, open-source accounting and business-management
platform for small and medium businesses including service and rental businesses. Its feature set should match QuickBooks Online Plus /
Advanced as it stands today, without the subscription. It must be good enough to replace QuickBooks
outright for real businesses. The first design partners are an event-services company (quotes → deposits → invoices,
labor + equipment, per-event profitability) and an equipment-rental company that runs its own operations portal and
will push billable events to Evenbooks through the API. One install hosts many companies as **separate organizations**
(separate books), with one login that switches between them.

**Evenbooks is a public open-source product** (AGPL-3.0, on the maintainer's personal GitHub, private until v1.0) for any
small or medium business, not just these two. The bar: **a QuickBooks Online user moves over without learning a new
platform.** That means the same navigation, "+ New" menu, form layouts, terminology, report names and banking
workflow, with their QuickBooks data imported and tied out to the cent. Copy familiarity, not trade dress: our own
name, logo, colors and icons. Mention "QuickBooks" only in factual statements such as "import from QuickBooks Online".

## Strategy: fork Bigcapital's engine, build a new QuickBooks-familiar front end (ADR-001)

See `PLAN.md` for the evidence and the options weighed. In short:

- Fork **Bigcapital** (`github.com/bigcapitalhq/bigcapital`, AGPL-3.0) with full history.
- **Keep its server**: NestJS, about 90 modules, a verified double-entry engine, 20+ reports, banking, reconciliation,
  recurring invoices, budgets, audit logs, webhooks.
- **Build a new web app** (`packages/web`) shaped like QuickBooks Online on top of the server's REST/OpenAPI API.
  Serve the upstream Zoho-style UI at `/classic` until the new app covers everything, then remove it.
- **Add the missing server modules** under `packages/server/src/modules/ob/`.
- Rebrand every user-visible "Bigcapital" string. Turn third-party telemetry (PostHog, New Relic) off by default.
- Keep upstream edits minimal and logged in `docs/UPSTREAM_DIFF.md`. Sync upstream monthly in its own PR.
- Watch `modules/EE/`: upstream says those modules "may be enterprise-only". Anything we depend on is AGPL in our
  fork today, so we own it from here on.

Alternatives considered and rejected:

- Akaunting: core modules are paywalled.
- Frappe Books: single-user desktop app.
- ERPNext / Odoo: too heavy.
- Invoice Ninja / Crater: no general ledger.
- GnuCash / LedgerSMB: dated, wrong architecture.
- Greenfield: rebuilds a working ledger. Kept only as a fallback.

## Step 0: discovery before any code (deliverables, in order)

1. Run the fork locally in Docker and seed a demo company (`scripts/evenbooks/accounting_invariants.py` is the starting point).
2. Write `docs/UX_PARITY_SPEC.md`: QuickBooks Online's current information architecture screen by screen (left nav,
   "+ New" menu groups, each form's fields and order, list columns and filters, report center and report names,
   banking tabs, settings, keyboard shortcuts, terminology). Map each item to an Evenbooks route and server API, and
   mark any server gap.
3. Write `docs/GAP_ANALYSIS.md`: one row per feature in the catalogue below. Columns: _Bigcapital has it?
   (yes / partial / no)_, _evidence (file or screen)_, _work needed_, _priority (P0–P3)_. Verify every "yes" by
   using the feature, not by reading the README.
4. Write `docs/ARCHITECTURE.md`: how `ob/` modules plug into the NestJS server, the tenancy model, job queue, PDF
   pipeline, and the new web app's API client generation. Include the upstream-sync strategy.
5. Produce a design system and clickable mockups of the key screens. **Stop for approval before building screens.**

## Feature catalogue (target = QuickBooks Online Advanced parity, minus payroll)

**Core accounting**

- Double-entry general ledger. Chart of accounts with QuickBooks-style account types/detail types and sub-accounts.
- Journal entries, including recurring and reversing entries.
- Recurring templates for invoices, bills, expenses and journals (scheduled, reminder-only, or auto-send).
- **Dimensions:** classes, locations and tags on every transaction line, filterable in every report.
- Closing date / period lock with a password override. Every override is logged.
- Full **audit log**: who changed what, with before/after values, on every record. Viewable and exportable.
- Multi-currency with daily exchange-rate fetch and realized/unrealized gain/loss.
- Accrual vs. cash basis toggle on every report.
- Fiscal-year settings and year-end close (retained earnings roll).

**Sales / accounts receivable**

- Customers and sub-customers (jobs), with contacts, terms, tax exemptions, credit limit, notes and attachments.
- Estimates/quotes with e-acceptance (customer signs online) → convert to invoice. **Progress invoicing** (% or line amounts against an estimate).
- **Deposits / retainers**: request a deposit on acceptance and apply it to the final invoice. Critical for events.
- Invoices, sales receipts, delayed charges/credits, credit memos, refunds, statements (balance-forward, open-item, transaction).
- Customer portal: view, pay, download and accept estimates.
- Online payments: Stripe (card + ACH) with payment links and pay-now buttons on invoice emails. Payouts are reconciled to deposits automatically.
- Automatic payment reminders, late fees and customizable email templates.
- Custom invoice/estimate designs (logo, colors, fields, layouts). Per-organization branding.
- Batch actions: send, print and receive multiple payments.

**Purchases / accounts payable**

- Vendors with 1099 eligibility, default expense account and terms.
- Purchase orders → bills (partial receipt), bills, bill payments (check, ACH or card record), vendor credits, expenses, checks with check printing (MICR layout optional).
- Billable expenses: mark expense lines billable to a customer/job, with markup, and pull them onto the next invoice.
- **1099-NEC/MISC** tracking, mapping and year-end report/export.
- Approval workflow for bills over a threshold.

**Banking**

- Bank and credit-card feeds via **Plaid** (or a pluggable provider). Manual import of CSV/OFX/QFX/QBO files.
- "For Review" queue: match to existing transactions, add, transfer or split.
- **Bank rules** with conditions, auto-categorize, auto-add.
- **Reconciliation** in the QuickBooks style: statement ending balance, check-off, difference to zero, reconciliation report, and undo reconcile (with audit entry).
- Transfers, deposits with undeposited-funds clearing account.
- **Receipt capture**: upload or photograph a receipt → OCR (Claude vision) extracts vendor, date, total, tax and category → match to a feed transaction or create an expense.

**Products, services & inventory**

- Service, non-inventory, inventory and bundle items. Price levels/rules per customer.
- FIFO inventory, quantity on hand, reorder points, inventory adjustments and valuation reports.
- **Rental assets** (rental-business extension, P1): fixed-asset register for rental equipment with depreciation schedules (straight-line/MACRS) and per-asset revenue and utilization roll-up.

**Projects, time & job costing**

- Projects tied to customers: budget vs. actual income, costs, labor and profitability.
- Time tracking (timesheet + timer). Billable time flows to invoices at the employee/service rate.
- Labor cost rates per worker so project profitability includes labor.
- Mileage tracking (manual + IRS rate table), billable or deductible.

**Sales tax**

- Tax agencies, rates and combined rates. Taxable/non-taxable items and customers.
- Sales-tax liability report, filing periods, record payment to agency.
- Pluggable automatic rate lookup by address (P2). Start with manual rates for <STATE(S)>.

**Reporting & analytics**

- Standard reports: P&L (plus by month, by class, by location, by customer, by project, vs. budget, vs. prior year), balance sheet (plus comparative), statement of cash flows, trial balance, general ledger, journal, transaction list, AR/AP aging summary + detail, open invoices, customer/vendor balance, sales by customer/item, expenses by vendor, inventory valuation, 1099 summary, sales-tax liability, audit log, reconciliation reports.
- **Custom report builder**: choose columns, filters, grouping, date range and basis. Save, schedule and email (PDF/XLSX/CSV).
- Every number drills down to the transactions behind it.
- Budgets (by account × month × class/location/customer) and budget vs. actual.
- Home dashboard: cash position, P&L trend, AR/AP, overdue invoices, bank balances vs. book, profit-by-project widgets.
- Cash-flow forecast (90 days, from open AR/AP + recurring).

**Users, security & administration**

- Multi-organization (one install, many companies), with a company switcher.
- Roles: Admin, Standard (custom granular permissions), Reports-only, Time-tracking-only, and **Accountant** (external accountant invite).
- MFA (TOTP), session management, password policy.
- Attachments on every transaction and contact, with a document inbox.
- Custom fields on customers, vendors, transactions and items.
- Workflow automations (trigger → condition → action, e.g. "invoice overdue 7 days → email + task").
- Full data export (CSV per entity + a complete JSON/SQL backup), nightly automated backups with tested restore.
- Public REST API with API keys + webhooks (invoice.created, payment.received, and so on). OpenAPI spec published.

**Migration from QuickBooks (P0, without it nobody can switch)**

- Importer for QuickBooks Online: chart of accounts, customers, vendors, items, open invoices/bills, and historical transactions as journal entries or native transactions where mappable. Source: QBO report/CSV exports (file import is the supported migration path; the QBO API (OAuth) importer is dropped, 2026-12-14). Map classes, locations, tax codes and attachments where possible.
- Opening-balance wizard as a fallback ("start fresh on <date>" using trial-balance import).
- **Validation step:** after import, Evenbooks's trial balance, P&L and balance sheet for the same dates must match the QuickBooks reports to the cent. Generate a diff report.

**AI assistant (Claude, optional, P2)**

- Auto-categorize bank feed transactions (learns from history and rules), with a confidence score. Low-confidence items stay in review.
- Natural-language report questions ("what did we make on events in October by customer?") → generated report definition, never raw SQL against prod.
- Draft invoices from an email or text description, and draft overdue-payment follow-ups.
- Anomaly flags (duplicate bills, unusual amounts, uncategorized aging).
- Use the latest Claude models via the Anthropic API. The key comes from the environment or a secret store, never the repo.

**Explicitly out of scope for v1:** payroll processing and payroll tax filing (integrate Gusto via API/journal import instead), and e-filing of tax returns.

## Integrations

- **External operations systems → Evenbooks:** a documented, idempotent API (stable external IDs) for creating customers, estimates, invoices (e.g. rental + delivery + fuel + damage lines) and payments, plus webhooks such as payment.received. Specify the contract in `docs/evenbooks/INTEGRATION_API.md` before coding.
- Stripe (payments), Plaid (bank feeds), SMTP/Resend (email), Anthropic API (AI features).

## UX standard

QuickBooks-level usability with our own visual identity: a global **+ New** menu, the left navigation recommended in
`UX_PARITY_SPEC.md` section 0.1 (QuickBooks Online's current app-based navigation, with sections expanded), global search across all entities, keyboard shortcuts,
inline line-item editing, and drill-down everywhere. Fully responsive. Installable PWA for receipt capture,
invoicing and time entry on a phone. Dark mode. Design the whole information architecture and get mockups approved
**before** building screens. Do not bolt screens on piecemeal.

## Engineering rules

- Correctness first. Money is stored as integer minor units or fixed decimals, never floats. Every posted transaction must balance (DB-level check + service-level assertion). Posted entries are never hard-deleted: void or reverse them, and keep the audit trail.
- **Accounting invariant test suite** that runs in CI: trial balance always nets to zero; AR/AP subledgers tie to their control accounts; bank reconciliation is idempotent; report totals equal the sum of their drill-downs; multi-currency revaluation round-trips.
- TDD for every accounting rule. Playwright end-to-end tests for the core flows: estimate → deposit → invoice → payment → bank match → reconcile → P&L. Run them for real before claiming anything works.
- Follow Bigcapital's existing code conventions. New features go in their own modules where possible.
- Secrets only in environment variables or a secret store. Nothing sensitive in git.
- Repo instructions go in `AGENTS.md`. `CLAUDE.md` contains only `@AGENTS.md`.
- Feature branches and PRs. Never commit straight to main.

## Deployment

Docker Compose on <HOSTING CHOICE: small VPS / home Proxmox VM / Azure>. Exposed only through a Cloudflare Tunnel
with Cloudflare Access in front (no open inbound ports). Nightly encrypted off-site backups (database + attachments)
plus a monthly scripted restore test. Upgrades follow a documented path: pull upstream, rebase our modules,
run the invariant suite, then deploy.

## Phased delivery

Follow the phase table in `PLAN.md` (0 Foundation → 1 Parity spec + design → 2–3 New web app → 4 Server gaps →
5 QuickBooks migration → 6 P1 gaps → 7 Production + design-partner cut-over → 8 Public v1.0 → 9 Beyond parity). Each phase:
spec → implementation plan → feature-branch PRs → e2e + invariant suites green against a live stack.

Cut-over criterion for each company: one full month run in parallel with QuickBooks, where Evenbooks's P&L, balance
sheet and bank reconciliations match QuickBooks to the cent. Only after that do we cancel the subscription.
