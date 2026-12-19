# ADR-0001: Fork the upstream engine and build a new QuickBooks-familiar front end

- **Status:** Accepted, 2026-12-12
- **Deciders:** project owner (visionintegrations), with an AI-assisted evaluation

## Context

Evenbooks must let QuickBooks Online users switch with no relearning. It needs QuickBooks Online Plus/Advanced
feature parity (minus payroll) and must be publishable as open source.

## Options

1. Use an existing open-source product as-is: the upstream engine, Akaunting, Frappe Books, ERPNext/Odoo, Invoice Ninja, GnuCash.
2. Fork the engine and re-skin its existing UI.
3. **Fork the engine, keep its server, build a new front end, add the missing server modules.**
4. Greenfield.

## Evaluation evidence (2026-12-12)

- The engine is actively maintained and AGPL-3.0. Its server is about 90 NestJS modules covering ledger, sales,
  purchases, inventory, banking (Plaid, rules, matching, reconciliation), recurring invoices, budgets, audit logs,
  transaction locking, webhooks, Stripe payment links and 20+ reports.
- Ran it in Docker and seeded a company through the API. Trial balance debits = credits, and A/R and A/P aging
  equal the hand-calculated values to the cent (`scripts/evenbooks/accounting_invariants.py`).
- Its UI (React + Blueprint.js, about 3,270 files) is modeled on Zoho Books. It is not QuickBooks-familiar.
- The others were rejected:
  - Akaunting: core modules paywalled.
  - Frappe Books: single-user desktop app.
  - ERPNext/Odoo: too heavy.
  - Invoice Ninja/Crater: no general ledger.
  - GnuCash/LedgerSMB: dated, wrong architecture.

## Decision

Option 3.

- The engine (the hardest part to make correct) is reused.
- Effort goes to the QuickBooks-familiar UI, the missing modules and the QuickBooks migration.
- Upstream stays mergeable because Evenbooks code lives in new packages/modules.

## Consequences

- Evenbooks is AGPL-3.0. A hosted offering must publish its source (we intend to anyway).
- We depend on the engine's data model. If a must-have feature is blocked by it, revisit with a new ADR
  (greenfield remains the fallback).
- **Open-core risk:** upstream's `modules/EE/` "may be enterprise-only". Everything in our fork today is AGPL, but
  future upstream EE features may not arrive. Plan on building what we need.
- Monthly upstream sync PRs, then check user-visible names, then the invariant suite.
