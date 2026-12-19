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
  - Upstream edits are noted in the commit message (2026-12-16 rows).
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

## PR #19 review fixes (2026-12-13)

- **Match guard (blocker)**: `POST ob/bank-feed/transactions/:id/match` now runs `BankFeedPostingService.match()`:
  `lockReviewLine()` (FOR UPDATE, must be For review), then the engine match in the same transaction. The engine's
  `MatchBankTransactions.matchTransaction` got an optional `trx` (noted in the commit message).
- **Upload size**: `bodyLimit.ts` mounts a 7 MB JSON parser on `/api/ob/bank-feed/imports*` only (called from
  `main.ts` before Nest's global parsers). Gotcha: the wrapper must not be named `jsonParser`, or Nest thinks
  JSON parsing is already set up and skips its global parser, so every other route gets no body.
- **Report**: voided BankFeedPostings and BankDeposits (original + same-date reversal, net zero) are left out of
  the uncleared lists. If a row of a voided document is cleared or reconciled, both rows stay so totals tie out.
- **Undo during an in-progress reconcile**: chosen design = **remove the tick** (not refuse). The engine auto-ticks
  every bank-feed row when a reconcile starts, so refusing would block nearly every undo during reconcile.
  `voidInTransaction` removes the posting's keys from in-progress drafts of every account it touches (bank and
  transfer side) and lowers the stored cleared balance / difference to match. Completed reconciliations still refuse.
- **Nits**: undo reads the line FOR UPDATE inside its transaction (engine `uncategorize` and
  `unmatchMatchedTransaction` take an optional `trx`); `GET imports` validates `account_id` with a DTO.
- **Browser-check display fixes**: sample-data add keeps category name + payee; match label names the document
  ("Matched · Invoice INV-2001", server sends `label` per match, unlabeled = engine-created payment); a single match
  candidate is pre-ticked; report rows use the reconcile screen's type labels; checks and payments cleared shows as a
  negative; "Reconciled on" is the local date; CSV with Date/Description/Amount headers skips mapping, ISO dates
  detected. QBO-sounding sentences reworded (rule 4).
- **Verified**: server jest `src/modules/ob/BankFeed` (77 tests), web vitest, lint, typecheck; live invariants on a
  slot 3: 180/180 (C1 26/26, including the 5 new review checks).

## Final PR #19 fixes (2026-12-13)

- **Wording (rule 4/12)**: reconcile start page, start form, history link and report labels reworded in our
  own words ("Bank reconciliation", "Begin reconciliation", "Withdrawals cleared", "Deposits cleared", "Bank fees
  or interest on this statement (optional)"); the reconcile vitest follows.
- **Adjustments update the draft totals**: `addAdjustments` now moves the stored `clearedBalance`/`difference`
  by the bank rows (index 1) of the new postings. Shared pure helper `draftTotalsAfter` in `reconcile.utils.ts`,
  also used by undo's `untickFromDrafts`. Unit tests + invariant "C1 adjustments update the stored cleared
  balance and difference of the draft".
- **DTO**: `MatchBankLineDto.matches` capped with `@ArrayMaxSize(50)`.
- **Upload limit**: import routes' JSON limit 7 MB -> 12 MB (2x the 5 MB file cap + 2 MB), so a fully quoted CSV
  doesn't 413 after JSON escaping. `bodyLimit.spec.ts` posts a 5 MB all-quotes body and checks 413 above 12 MB.
- **OpenAPI**: `shared/sdk-ts/openapi.json` + `src/schema.ts` regenerated (17 C1 paths, 552 unique operation ids).
  Method: from `packages/server`, `pnpm run openapi:export` with the env of `.github/workflows/generate-openapi.yml`
  plus a dummy `S3_BUCKET` (the S3 module throws "bucket is required" otherwise; no DB/Redis needed, the
  connection errors are harmless), then `pnpm run generate && pnpm run build` in `shared/sdk-ts`. Gotcha: with
  no S3_BUCKET the export exits 1 silently.

## Rebase onto A1 and B3 (2026-12-13)

- Rebased on main after A1 (void, closing date) and B3. C1 postings (`post()`: add, split, transfer, reconcile
  adjustments, rule auto-add) and undo (`voidInTransaction`) already call the engine `TransactionsLockingGuard`,
  and A1's `ObBooksClosingModule` is global, so the closing date and its password override apply to them with no
  code change. Proven by `BankFeedPosting.closing.spec.ts` and the invariant block `c1_closing_checks()`.

- Security review (MEDIUM, `parsers/csv.ts`): the sheet reader sniffs the format, so CSV content that starts like
  SYLK, HTML, DIF, RTF, zip or OLE is now refused (`BANK_FEED_FORMAT_UNKNOWN`), and the worksheet's declared
  `!ref` range is checked against the row/column caps before `sheet_to_json` expands it. One-shot fix: later
  findings that are only variants of this are accepted risk, not reworked.

## Follow-ups (from the browser check, not fixed)

- The first live rule gets priority 0.
- Undeposited Funds appears as a bank-feed account card.
- The category list is unsorted and mixes account types.
- Test rule shows a count instead of the list of matching lines.
- An undone posting and its void both show (unticked) on the engine reconcile screen; the report hides them.
- Sample reconciliation `rec1` has inconsistent counts.
- The Split Add button stays enabled while the split is unbalanced.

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
