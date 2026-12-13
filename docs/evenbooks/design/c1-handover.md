# C1 bank feed and reconcile: handover

Branch `ws/c1-bank-feed`. Design: `docs/evenbooks/design/c1-bank-feed.md`. Written so a fresh agent can continue.

## Done

- **Engine** (`packages/server/src/modules/ob/BankFeed/`, migration `20261216150000_ob_bank_feed.ts`):
  - OFX/QFX/QBO (SGML and XML) and CSV import (CSV reads through `Import/sheet_utils` read-only). It has
    preview, dedupe by FITID or content hash, and caps of 5 MB, 10,000 rows and 200 CSV columns. The OFX
    tokenizer is linear.
  - Provider seam: `providers/` (file provider, plus a Plaid provider that stays off unless configured).
  - Add (expense/deposit, single category or split, payee, Class/Location), transfer and match (engine
    match plus A5 deposits as a match type).
  - Exclude, plus undo. Undo voids a `BankFeedPosting` with reversing rows and never deletes.
  - Rule settings: auto-add, exclude, split by % or amount, and a test endpoint.
  - Reconcile extras: service charge and interest postings, the report, and audit entries on finish/undo.
  - Endpoints: `/api/ob/bank-feed/*`, `/api/ob/bank-rules/*`, `/api/ob/reconciliations/:id/{adjustments,report}`.
  - Upstream edits are logged in `UPSTREAM_DIFF.md` (2026-12-16 rows).
- **Tests**: 59 jest tests pass in `src/modules/ob/BankFeed` (parsers, posting utils, deposit-match guard).
  Server `tsc` and eslint are clean.
- **Security review fixes** (commit d9caa6346):
  - A deposit can't be matched twice, and can only match money in on its own bank account.
  - The OFX scan is linear, and the row and column caps are in place.
- **Invariants**: a `# ---- C1 bank feed & reconcile (Team Banking) ----` section in
  `scripts/evenbooks/accounting_invariants.py` with about 20 checks. It compiles but has **not been run
  live yet**.
- **Web data layer** (`packages/web/src/data/banking/`):
  - `types.ts` and `engine.ts` (every call mapped).
  - `source.ts` has the `BankingSource` interface and `bankingDs()`.
  - The `ObPath` entries are added in `data/engine/http.ts`.
  - Web typecheck is clean.

## Left

Items 1-4 of the previous list are done (see "Done since the crash" below). What remains:

1. **PR.** Open the PR into `main` once GitHub Actions can run again, have a separate agent review it, then
   merge. Expect CI to show the 8 known Playwright failures only.
2. **Browser check.** The screens are covered by vitest (jsdom). Click through `/banking`, `/rules` and
   `/reconcile` once in a real browser against a slot running `evenbooks/server:c1` (Playwright via the repo's
   playwright-core, see the gotchas memory), with a real OFX/QBO file.
3. **Known gaps** (unchanged, listed below under Gotchas). The biggest ones for QuickBooks parity: postings show
   as "Bank feed" rather than engine Expense/Deposit documents, and Excluded "Delete" is not built.
4. **Live aggregator.** Only the seam exists (`providers/`, Plaid provider off unless configured). Needs an
   operator account (a human).

## Done since the crash (2026-12-13)

- **Live verification**: image `evenbooks/server:c1` rebuilt from 39fef2a75; on slot 2 the worktree's
  `accounting_invariants.py` passed **175/175** (C1 21/21, base 9, A3 15, A4 23, A5 43, A2 23, A6 41). No script or
  engine change was needed.
- **Web mock**: `mocks/banking.ts` (`mockBanking`, `resetMockBanking`); `bankingDs()` picks it for sample-data
  sessions. React Query options in `data/banking/queries.ts` (`bq`, `invalidateBanking`).
- **Web screens**: Bank transactions rewired to `bankingDs()` (cards, tabs, one-click accept, add/split/match/
  transfer/exclude/undo, batch actions), `UploadWizard.tsx` (file, CSV mapping, review, import), Link account
  dialog (providers), `rules/` (Rules page + drawer + Test rule), `reconcile/` (start, screen, history, report).
  Routes in `router.tsx`; Reconcile and Rules un-planned in `app/nav.ts`.
- **Tests**: web typecheck + lint clean, vitest 27 files / 193 tests pass (banking: mock 6, bank transactions 4,
  rules 4, reconcile 3). `src/test/setup.ts` now extends vitest's own `expect` with jest-dom matchers, because a
  fresh `pnpm install` hoists vitest 2.x and `@testing-library/jest-dom/vitest` then binds to the wrong one.

## Gotchas

- `git fetch` fails in agent worktrees, so use local refs.
- The pre-commit hook formats staged files only. Stage by path.
- The tenant knex uses snake-case mappers. MariaDB has no array insert, so insert row by row.
- Banking models are not global. `BankFeed.module.ts` imports the engine banking modules that export them.
- Engine reconciliation undo defaults to `cascade=false`, which only works on the latest reconciliation.
- The engine rule update is `PUT /api/banking/rules/:id`. Bulk exclude is `PUT /api/banking/exclude/bulk {ids}`.
- Known gaps (put them in the final report):
  - Postings show as "Bank feed", not as engine Expense/Deposit documents.
  - Unmatching leaves the engine-created payment posted.
  - Voiding an A5 deposit isn't blocked while it's matched.
  - Excluded "Delete" is not built (rows are kept, and dedupe stops re-import).
  - Upstream `not_contains` is case-sensitive.
  - Plaid needs an operator account (needs a human).

## How to verify

- `cd packages/server && npx jest src/modules/ob/BankFeed && npx tsc --noEmit -p tsconfig.json && npx eslint src/modules/ob/BankFeed`
- `cd packages/web && npm run typecheck && npm run lint && npx vitest run`
- Live: the slot flow above, then `python scripts/evenbooks/accounting_invariants.py http://127.0.0.1:<port>`.
