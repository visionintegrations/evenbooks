# Evenbooks

**Open-source accounting for small business, designed so QuickBooks Online users feel at home on day one.**

Evenbooks aims to be a direct replacement for QuickBooks Online Plus/Advanced. It has the same workflow,
navigation and vocabulary, imports your QuickBooks company, and checks that the import matches QuickBooks to
the cent. It costs nothing, has no subscription, and you can self-host it with your data in your own hands.

> **Status: pre-alpha, under active development. Not ready for real books yet.** See the
> [project plan](docs/evenbooks/PLAN.md).

## What's here today

Evenbooks is built on the accounting engine of [Bigcapital](https://github.com/bigcapitalhq/bigcapital)
(AGPL-3.0). It provides:

- a double-entry general ledger
- invoices, estimates, bills and expenses
- inventory
- bank feeds, bank rules and reconciliation
- recurring invoices, budgets and audit logs
- multi-currency
- 20+ financial reports

On top of that engine we are building:

- **A new web app shaped like QuickBooks Online.** It has the same left navigation, "+ New" menu, forms,
  report names and banking review flow, so there's nothing new to learn.
- **QuickBooks Online migration** by file import (QuickBooks exports and an opening-balance wizard), with a tie-out report comparing the trial balance, P&L, balance sheet,
  A/R and A/P.
- **The features a QuickBooks user expects that the engine lacks:**
  - Classes and Locations, deposits/retainers, progress invoicing, undeposited funds, statements
  - projects with time tracking and job costing
  - purchase orders, 1099s, mileage
  - a customer portal

## Run it locally (developers)

```bash
cp .env.example .env          # then fill in APP_JWT_SECRET, CLICKHOUSE_PASSWORD, GARAGE_* (see comments)
# build from git (not the working tree): upstream has paths differing only by case, which Windows/macOS checkouts merge
git archive HEAD | docker build -f packages/server/Dockerfile -t evenbooks/server:dev -
git archive HEAD | docker build -f packages/web/Dockerfile -t evenbooks/web:dev -
git archive HEAD | docker build -f packages/webapp/Dockerfile -t evenbooks/webapp:dev -
export EVENBOOKS_SERVER_IMAGE=evenbooks/server:dev EVENBOOKS_WEB_IMAGE=evenbooks/web:dev EVENBOOKS_WEBAPP_IMAGE=evenbooks/webapp:dev
docker compose -f docker-compose.prod.yml -f docker-compose.evenbooks.yml up -d \
  redis mysql garage clickhouse gotenberg database_migration server webapp web proxy
python scripts/evenbooks/accounting_invariants.py http://localhost   # seeds a demo company and checks the books
```

`http://localhost` opens the new web app; the classic app is at `http://localhost/classic` until it is removed.

Bind `PUBLIC_PROXY_PORT` to `127.0.0.1:<port>` in `.env` if you do not want the app reachable from your network.
Never start the `auto-update` service in the compose file: it would replace the Evenbooks images with upstream Bigcapital ones.

Developer setup with hot reload is described in [AGENTS.md](AGENTS.md).

## Contributing

The repository is private until v1.0 and will open to contributions after that. Read [AGENTS.md](AGENTS.md)
for conventions.

## Licence and credits

Evenbooks is licensed under the **GNU AGPL-3.0** (see [LICENSE](LICENSE)). It is a fork of Bigcapital by
Bigcapital Technologies; see [NOTICE](NOTICE). Evenbooks is not affiliated with or endorsed by Intuit Inc.
QuickBooks is a trademark of Intuit Inc. It is mentioned only to describe compatibility and migration.
