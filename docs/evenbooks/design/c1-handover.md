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

1. **Live verification.**
   - The image `evenbooks/server:c1` was built before the fix commit, so rebuild it:
     `git archive HEAD | docker build -f packages/server/Dockerfile -t evenbooks/server:c1 -`.
   - Run `slot.py acquire` → `deploy $S c1 --migrate` → `invariants $S`.
   - Fix the C1 checks. Expect small payload/path mismatches: `a4_get` keys, the `vend_id`/`other_inc`
     helpers (`vend_id` may not exist in the seed, so define it inside `c1_checks`), and the error-code
     strings in `c1_err`.
   - Finish with `deploy $S dev` and `release $S`.
2. **Web mock source.** Write a `mockBanking` that implements `BankingSource` from
   `mocks/fixtures/banking.ts`. Then make `bankingDs()` pick mock or engine the way `data/source.ts` does
   (`getSession`).
3. **Web screens.**
   - Rewire `features/banking/BankTransactionsPage.tsx` and `FeedRowEditor.tsx` (they still use `mockApi`)
     to `bankingDs()`: cards, tabs, add/split/match/transfer/exclude/undo, bulk accept/exclude.
   - Add the upload wizard (file → detect → CSV mapping → preview → import).
   - Add a Rules page (`/rules`), and Reconcile pages (`/reconcile` start, screen with ticks and difference,
     history, report).
   - Add routes in `router.tsx`, and remove `planned: true` for Reconcile/Rules in `app/nav.ts`.
   - Add vitest tests, then run `npm run typecheck`, `npm run lint` and the vitest suite.
4. **ROADMAP C1 row:** mark it partial until items 1–3 are done.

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
