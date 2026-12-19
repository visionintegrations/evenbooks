# ADR-0003: Multi-currency and upstream-only features in the new web app

- **Status:** Proposed, 2026-12-14 (M8 web parity slice P10, `design/m8-web-parity.md` item 10)
- **Deciders:** project owner (visionintegrations), with AI-assisted implementation

## Context

Milestone 8 removes the classic UI (`packages/webapp`) at 1.0. The parity audit (`design/m8-web-parity.md`) left four
gap rows that are not obviously part of the product and asked for a decision on each:

| Row | Feature                                       |
| --- | --------------------------------------------- |
| G25 | Multi-currency (currencies, rates, gain/loss) |
| G30 | Warehouses, warehouse transfers, branches     |
| G31 | Landed cost allocation on bills               |
| G32 | API keys for integrations                     |

The product goal (`PLAN.md`) is that someone who keeps their books in QuickBooks Online can move to Evenbooks without
relearning their workflow. The target is small businesses; the first design partners are in event services and
equipment rental. A feature earns a place in the new app if that user expects to find it, or if leaving it out stops
them from switching. A feature that only exists because the engine is a fork of the upstream engine does not.

Each decision also has to say what happens to companies that already used the feature through the classic UI, since
those screens go away at 1.0.

## What the code does today (checked on `main`, 2026-12-14)

**Multi-currency (G25).**

- Engine: `Currencies` module (`/currencies`: list, add, edit, delete, get by code) and `ExchangeRates` module, which
  has a single route, `GET /exchange-rates/latest`. That route calls the Open Exchange Rates service and only works
  when an operator sets `OPEN_EXCHANGE_RATE_APP_ID`. There is no stored history of rates per company.
- Document DTOs already carry a currency and an `exchangeRate`: invoices, estimates, recurring invoices, credit
  notes, payments received, bills, bill payments, expenses, manual journals and bank transactions. The ledger
  converts each entry by its rate (`Ledger.ts`), and accounts carry a currency code.
- Realized gain or loss is posted when a foreign-currency payment is received or a bill is paid
  (`PaymentReceivedAccrualGL.ts`, `BillPaymentAccrualGL.ts`) to the seeded "Exchange Gain or Loss" account.
- Nothing revalues open foreign balances at a date: a search for unrealized gain/loss finds no code and no report.
- Web: the customer form has a currency code field that defaults to the home currency and can be edited only until the customer is saved; the customer detail page shows it. No transaction form sends a foreign
  currency or a rate other than 1, and there is no currencies or rates screen.

**Warehouses and branches (G30).**

- Engine: `Warehouses`, `WarehousesTransfers` and `Branches` modules with CRUD, `activate` and mark-as-primary routes.
  Both features are off by default (`FeaturesConfigure.ts`) and there is no route to turn them off again.
- Once branches are active, the engine rejects new or edited documents without a branch (`BRANCH_ID_REQUIRED`, from
  the `Branches/subscribers/Validators/*` subscribers). Once warehouses are active, invoices, sales receipts, estimates, credit notes, bills, vendor credits and inventory adjustments need a warehouse on the document or on every line (`WAREHOUSE_ID_NOT_FOUND`, from the `Warehouses/subscribers/Validators/*` subscribers).
- Web: nothing. It never sends `branch_id` or `warehouse_id`. Class and Location tracking from the A2 dimensions
  module (`/api/ob/dimensions/*`) already covers the reporting use that branches serve elsewhere.

**Landed cost (G31).**

- Engine: `EE/BillLandedCosts` (`/landed-cost`: allocate a bill's cost to other purchases, list, delete an
  allocation). It sits behind the `LANDED_COST` feature flag, off by default. A bill that has allocations cannot be
  deleted (`BILL_HAS_ASSOCIATED_LANDED_COSTS`).
- Web: nothing.

**API keys (G32).**

- Engine: `Auth/AuthApiKeys.controllers.ts` (`/api-keys`: list, `generate`, `:id/revoke`) plus the API-key auth
  strategy and guard. Recent server-only changes (#84) settled how keys behave:
  - only administrators can list, create and revoke keys;
  - a key acts as the user who made it, and stops working if that user becomes inactive or leaves the company;
  - keys are revoked by a password reset, by signing out everywhere, by turning two-step sign-in off, and by an
    administrator resetting a user's two-step sign-in; a user changing their own password keeps them;
  - keys have no scopes.
- Web: no API-keys screen. The profile pages only mention keys in messages (a password change leaves keys working;
  password and two-step settings cannot be changed with a key).

## Decision

| Row | Feature                         | Decision                                 | Owner                      |
| --- | ------------------------------- | ---------------------------------------- | -------------------------- |
| G25 | Multi-currency                  | **Build in `packages/web` before 1.0**   | New workstream M8-FX (L)   |
| G32 | API keys                        | **Build in `packages/web` before 1.0**   | Team Sales (S)             |
| G30 | Warehouses, transfers, branches | **Drop** from the new app, keep the data | P10 compatibility task (S) |
| G31 | Landed cost allocation          | **Drop** from the new app, keep the data | P10 compatibility task (S) |

### G25 Multi-currency: build before 1.0

A business that invoices or pays in more than one currency cannot keep its books without it, and QuickBooks Online
users who have it switched on expect it to be there. The ledger side is already done (document rates, ledger
conversion, realized gain/loss), but the engine still needs four pieces (a rate table, revaluation, the gain/loss
reports and an on/off setting), and every transaction form changes on the web, so the whole is size L. It is its own
workstream; the outline is below.

### G32 API keys: build before 1.0

The engine side is finished and its rules are fixed, so the web work is a small settings screen: list keys, make one,
revoke one. Team Sales owns it. The screen describes what the engine does and nothing more:

- it is shown to administrators only;
- it says that a key acts as the person who made it;
- it lists the events that revoke keys (above);
- it offers no permission or scope choices, and its copy does not suggest a key can be limited.

### G30 Warehouses, warehouse transfers, branches: drop

These are not part of the plans a small QuickBooks Online business uses, and Class and Location tracking covers the
reporting need. Nothing is built for them, before or after 1.0. If design partners later ask for multi-site stock,
that is a new proposal, not a port of the classic screens.

- **Existing data:** kept, unchanged and not migrated. Branch and warehouse tags stay on posted entries and inventory
  transactions, so totals in every report stay correct. Past warehouse transfers stay posted. After 1.0 there is no
  screen to view stock per warehouse or to create transfers; that data stays readable through the API and export.
- **What the engine keeps doing:** the modules stay as they are. Activated companies keep their validation, so the
  new app must satisfy it: when the company has branches or warehouses active, the web fills in the primary branch
  and primary warehouse on every document it saves, and shows a one-line notice in Settings that the company has
  this classic feature on. New companies never see it: the features stay off by default and the new app never calls
  the `activate` routes.

### G31 Landed cost allocation: drop

Spreading freight and duty over purchased stock is advanced inventory costing that the target audience does not use,
and QuickBooks Online users do not expect to find it. Nothing is built, before or after 1.0, unless a design partner
asks.

- **Existing data:** kept, not migrated. Existing allocations stay in the inventory cost and the ledger, so cost of
  goods and stock values do not change. After 1.0 there is no screen to add allocations.
- **What the engine keeps doing:** the module and its feature flag stay. A bill with allocations still cannot be
  deleted; the web maps `BILL_HAS_ASSOCIATED_LANDED_COSTS` to a plain message saying the bill's cost was spread
  to other purchases and must be unallocated first (through the API, since there is no screen).

## Multi-currency slice outline (M8-FX)

**Engine gaps** (new code in `packages/server/src/modules/ob/`, upstream files untouched where possible):

1. A per-company exchange-rate table (currency, date, rate) with list, add and edit routes. Documents default their
   rate from the latest stored rate on or before the document date. The online lookup stays optional and off unless
   an operator sets the key; manual entry always works.
2. Revaluation: at a chosen date, compute the unrealized gain or loss on open foreign-currency receivables, payables
   and bank balances, and post it as a journal that reverses on the next day. The journal is voided or reversed,
   never deleted.
3. Reports: realized gain/loss (from the entries the engine already posts) and unrealized gain/loss (from item 2).
4. A company setting that turns multi-currency on. The engine has none today (web item 1 depends on it): add it,
   make it one-way once a foreign-currency document exists, and keep the home currency fixed after the first posted
   transaction. That last part partly exists: `OrganizationBaseCurrencyLocking` already blocks changing the base
   currency once locked models hold data; check its coverage and add what is missing.

**Web screens** (`packages/web`):

1. Settings: turn on multi-currency, choose currencies, enter and edit rates.
2. Customers, vendors, bank and credit card accounts: a currency field, fixed after the first transaction.
3. Every sales, purchase, payment, deposit, transfer and journal form: when the contact or account is in another
   currency, show the currency, a rate field filled from the table, and totals in both currencies.
4. Lists, registers and aging: amounts in the document currency with the home-currency equivalent.
5. The two gain/loss reports and the revaluation action.

**Accounting checks** (each gets a test first and a check in `scripts/evenbooks/accounting_invariants.py`):

- every posted foreign-currency transaction balances in the home currency;
- a fully paid foreign invoice or bill leaves zero foreign and zero home balance, and the difference sits in Exchange
  Gain or Loss;
- after revaluation, each open foreign balance in the home currency equals its foreign amount times the revaluation
  rate.

**Acceptance criteria.** On the live stack a user turns on multi-currency, adds a currency and a rate, creates a
customer in that currency, invoices them, receives a partial payment at a different rate and sees the realized
gain/loss in its report and on the Profit and Loss; runs revaluation at month end and sees the unrealized gain/loss
report and the reversing journal; repeats the flow on the purchase side; and the invariant script passes.

**Rough size: L**, about four PRs: (a) engine rate table, revaluation and reports; (b) settings, contacts and
accounts; (c) transaction forms and payments; (d) lists, aging, reports and the end-to-end spec.

## Alternatives considered

- **Defer multi-currency to after 1.0.** Rejected: removing the classic UI at 1.0 would leave companies that already
  bill in another currency with no screen for it, and much of the ledger work (document rates, realized gain/loss) is already done.
- **Port warehouses and branches.** Rejected: two more concepts on every form for a need the target users rarely have,
  and Location tracking already covers branch reporting.
- **Migrate branch and warehouse tags into Location tracking.** Rejected for now: the tags do not change any total,
  and a migration would rewrite history for little gain. It can be revisited if a design partner needs per-location
  reports for old data.
- **Keep the classic UI reachable for these features after 1.0.** Rejected: 1.0 removes the classic UI completely.

## Consequences

- M8 is done only after M8-FX, the API-keys screen and the P10 compatibility task (primary branch and warehouse
  fill, the Settings notice, the landed-cost error message) are merged.
- Companies that used warehouses, branches or landed cost keep correct books but lose the screens for those features
  at 1.0. Release notes must say so.
- The warehouses, branches and landed-cost modules stay in the engine as upstream code, so upstream syncs are not
  affected.
