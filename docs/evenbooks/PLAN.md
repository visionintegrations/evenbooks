# Evenbooks: project plan

_Drafted 2026-12-12. Status: awaiting the maintainer's go-ahead._

## Goal

Evenbooks is a free, open-source (AGPL-3.0), self-hostable accounting platform that a QuickBooks Online user
can switch to **without learning a new product**:

- the same navigation, the same "+ New" menu, the same form layouts and the same terminology
- the same report names and the same banking workflow
- their QuickBooks data imported and reconciled to the cent

It is a public product for any small or medium business. Two design-partner companies (event services and equipment
rental) are the first production users and the proving ground.

What we copy is **familiarity, not trade dress**. Evenbooks has its own name, logo, colors and icons, while the
layout, workflow and vocabulary match what a QuickBooks user expects. "QuickBooks" appears only in factual
statements ("import from QuickBooks Online"). This keeps the public repo safe from trademark and trade-dress claims.

## Decision: fork Bigcapital's engine, build a new QuickBooks-familiar front end

### Evidence (hands-on evaluation, 2026-12-12)

- **Active:** the latest commit is from today, and it has an e2e Playwright suite.
- **Licence:** AGPL-3.0, compatible with publishing Evenbooks publicly.
- **Server:** about 2,950 TypeScript files across **about 90 NestJS modules**, including:
  - accounts, manual journals, invoices, estimates, receipts, credit notes and refunds
  - payments received, bills, bill payments, vendor credits, expenses
  - items, inventory costing, warehouses and branches
  - bank accounts, Plaid, bank rules, matching, categorizing and **reconciliation**
  - **recurring invoices**, **budgets** and budget vs. actual, **tracking categories**, **transaction locking**
  - **audit logs**, roles, attachments, import/export, **webhooks**, API keys, idempotency
  - Stripe payment links, PDF templates, multi-currency and exchange rates
  - 20+ financial reports
- **Ran it locally in Docker** (localhost only) and seeded a demo company through the API: customer, vendor,
  service item, 2 invoices, a partial payment, a bill and an expense. **Trial balance debits = credits**
  (3,581.13 = 3,581.13), and **A/R aging = 935.30**, exactly the hand-calculated figure.
  Script: `scripts/evenbooks/accounting_invariants.py`.
- **Front end:** about 3,270 files of React 18 + Blueprint.js. Its look and navigation are modeled on Zoho
  Books, not QuickBooks (`screenshots/`). Re-skinning it would not produce a QuickBooks-familiar product.
- **Missing on the server:** projects and time tracking, purchase orders, 1099s, mileage, customer portal,
  deposits/retainers, progress invoicing, statements, delayed charges, undeposited funds, QuickBooks import,
  QuickBooks-style account detail types, separate Class and Location dimensions.
- **Risk:** a `modules/EE/` folder (audit logs, recurring journals, workspaces, batches, landed costs) whose
  AGENTS.md says it "may be enterprise-only". It is in the AGPL repo today, but the maintainers could move
  future features to a closed edition. Mitigation: we own our fork, and anything we depend on is already AGPL in our copy.

### Options weighed

| Option                                                                                                                    | Verdict                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Use Bigcapital as-is                                                                                                   | Not QuickBooks-familiar, and too many gaps.                                                                                                                                                                                                              |
| B. Fork and re-skin the existing front end                                                                                | 3,270 files of Zoho-style screens: still feels foreign, and the result would be a half-rewrite anyway.                                                                                                                                                   |
| **C. Fork, keep the server (engine + API), build a new front end shaped like QuickBooks, add the missing server modules** | **Chosen.** Reuses the hardest and most error-prone part (the general ledger, inventory costing, 20+ reports, banking) and puts our effort where the switching experience lives. The server stays close to upstream, so we can keep pulling their fixes. |
| D. Greenfield                                                                                                             | Months spent rebuilding a ledger and reports that already work and already tie out. Keep it only as a fallback if the server's data model blocks a must-have feature.                                                                                    |

## Architecture (target)

```
evenbooks/                     (fork of bigcapitalhq/bigcapital, renamed, AGPL-3.0)
  packages/server              upstream engine + new modules (Evenbooks-owned code under src/modules/ob/)
  packages/web                 NEW QuickBooks-familiar React app (TypeScript, Vite, Tailwind + Radix/shadcn,
                               TanStack Query/Table, React Hook Form + Zod, generated API client from the OpenAPI spec)
  packages/webapp              upstream UI, served at /classic during the transition, removed at 1.0
  packages/importer-qbo        QuickBooks Online file import (CSV/report exports) + tie-out report; the API importer is dropped
  packages/invariants          accounting invariant test suite (runs in CI against a live stack)
  deploy/                      one-command docker compose install, Cloudflare Tunnel option, backup/restore scripts
  docs/                        ADRs, UX parity spec, gap analysis, user guide ("Coming from QuickBooks")
```

Rules:

- Upstream files are edited only when unavoidable, and each edit is logged in `docs/UPSTREAM_DIFF.md`.
- A monthly upstream sync goes through its own PR.
- Money is stored as fixed decimals, never floats. Posted entries are voided or reversed, never deleted.

## Phases

| #   | Phase                                              | Main deliverables                                                                                                                                                                                                                                                                                                                                                                   | Gate                                                                                                   |
| --- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 0   | **Foundation**                                     | Private repo `visionintegrations/evenbooks`, forked with history. Rebrand all user-visible "Bigcapital" strings. Telemetry (PostHog/New Relic) off by default. CI (lint, unit, e2e, invariants). `AGENTS.md`. ADR-001 (this decision). Dev stack with one command.                                                                                                                  | CI green, app boots as Evenbooks.                                                                      |
| 1   | **QuickBooks parity spec + design**                | `docs/UX_PARITY_SPEC.md`: QuickBooks Online's information architecture screen by screen (nav, "+ New" menu, every form's fields and order, list columns, report center, banking tabs, settings, keyboard shortcuts, terminology), each mapped to Evenbooks routes and APIs. `docs/GAP_ANALYSIS.md` verified hands-on. Design system plus clickable mockups of about 12 key screens. | **the maintainer approves the mockups.** Ideally a QuickBooks-experienced bookkeeper reviews them too. |
| 2   | **New web app: core**                              | App shell (left nav, "+ New", global search, company switcher, dark/light), Dashboard. Sales: invoices, estimates, sales receipts, receive payment, credit memos, refunds, customers. Expenses: expenses, checks, bills, pay bills, vendor credits, vendors. Chart of accounts, journal entries. Products & services. Every screen backed by existing APIs.                         | Playwright e2e for every flow, and the old UI no longer needed for daily work.                         |
| 3   | **New web app: banking + reports**                 | Banking "For Review / Categorized / Excluded" tabs, rules, reconcile workflow + reports, transfers, deposits. Reports center with QuickBooks report names and layouts, customize panel, drill-down, export, memorized reports.                                                                                                                                                      | Invariant suite green, and reports drill down to the cent.                                             |
| 4   | **Server gaps (P0 for switching)**                 | QuickBooks account types/detail types. Class + Location dimensions on all lines and reports. Undeposited funds + bank deposits. Deposits/retainers + progress invoicing. Statements. Delayed charges/credits. Customer portal (view, pay, accept estimate). Recurring transactions for every type. Closing date with password. Sales-tax center.                                    | TDD for every accounting rule, plus the invariant suite.                                               |
| 5   | **QuickBooks Online migration**                    | File import (QuickBooks Online CSV/report exports) plus an opening-balance wizard; this is the supported migration path. The one-click API importer is dropped (2026-12-14). Mapping UI. **Tie-out report**: trial balance, P&L, balance sheet, A/R and A/P compared with QuickBooks for the same dates.                                                                            | A real design-partner QuickBooks company imports and ties out to the cent.                             |
| 6   | **Server gaps (P1)**                               | Projects + time tracking + labor cost, purchase orders, 1099 tracking + report, mileage, billable expenses + markup, custom fields, bill approvals, budgets UI, custom report builder + scheduled email.                                                                                                                                                                            |                                                                                                        |
| 7   | **Production readiness + design-partner cut-over** | Security review, MFA everywhere, backups + restore test, install docs, upgrade path. Deploy for the design partners. **One-month parallel run per company.** Operations-system → Evenbooks API integration.                                                                                                                                                                         | The parallel run ties out, then cancel QuickBooks.                                                     |
| 8   | **Public release (v1.0)**                          | Make the repo public, project site, demo instance with sample company, "Coming from QuickBooks" guide, contribution guide, release images on GHCR.                                                                                                                                                                                                                                  |                                                                                                        |
| 9   | **Beyond parity**                                  | Claude-powered features (auto-categorize, receipt OCR, natural-language reports), workflow automations, cash-flow forecast, mobile PWA, rental-asset register, optional hosted offering.                                                                                                                                                                                            |                                                                                                        |

Rough sizing with AI-agent implementation and the maintainer reviewing:

- Phases 0–1: about 2 weeks.
- Phases 2–5 (switch-ready): about 2–3 months.
- Phases 6–8: about another 1–2 months.

The biggest single risk to these estimates is the QuickBooks importer.

## How the work runs

- Each phase gets a written spec, then an implementation plan (task-by-task), then subagent-driven development
  on feature branches, then a PR with review, then merge. No direct commits to main.
- Hard rule: accounting changes are test-first, and nothing is "done" until the e2e + invariant suites pass against a live stack.
- Weekly checkpoint for the maintainer: what shipped, screenshots, decisions needed.
