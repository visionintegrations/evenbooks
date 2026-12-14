# M2 (web): opening-balance wizard

Status: built (`packages/web/src/features/opening-balances/`). Engine side is merged (`packages/server/src/modules/ob/Migration/`, design in
[`m1-csv-import.md`](m1-csv-import.md), "M2" section). This note covers only the `packages/web` screen.

## Problem

A company moving from QuickBooks Online needs its balance-sheet balances as of the last day it closed in
QuickBooks (the **conversion date**) without double counting the open invoices and unpaid bills that M1 already
imported. The engine can preview and post that journal; there is no screen for it. ROADMAP: "M2 ... Engine merged;
web wizard pending."

## How QuickBooks Online users expect it to work (familiarity, not copy)

QuickBooks Online has no single "opening balance wizard". Users meet opening balances in three places, and the wizard
borrows the field order and words of each (UX_PARITY_SPEC §553 account form, §3.17 journal entry, §10 vocabulary):

- the account form's **Opening balance** + **as of** date (balance-sheet types only);
- a **journal entry** grid (Account, Debits, Credits, Description) where the difference lands in
  **Opening Balance Equity**;
- the import flows' step bar (choose, map, review, finish) with a final "nothing is saved until you confirm" step.

All explanatory text is our own; no Intuit wording, branding, icons or colours. "QuickBooks" appears only in factual
migration wording ("the last day of your books in QuickBooks").

## What the user does

Route `/migration/opening-balances`, a full-page wizard inside the `app` layout with a step bar
(1 Date, 2 Balances, 3 Review, 4 Done). Back/Next keep state in the component; nothing is written before step 3's
**Post opening balances**.

1. **Conversion date.** One date field, label "Opening balances as of", default = last day of the previous month.
   Help text: balances are as of the end of this day; transactions after it are entered in Evenbooks. On load the
   wizard runs a probe dry-run (see "Existing journal"). If a closing date exists (`GET /api/closing-date`) and the
   date is on or before it, show an inline warning now, not only at post time.
2. **Balances.** A grid in journal-entry column order: **Account**, **Debits**, **Credits**, **Description**
   (read-only "Opening balance"). Account picker = the existing `Combobox` fed by `accountTree()` from
   `lib/accounts.ts`, filtered to balance-sheet types (bank, A/R, other current asset, fixed asset, other asset, A/P,
   credit card, current and long-term liability, equity). Amount cells = the existing `Input` with `parseMoney` /
   `formatRowAmount` from `features/journal/journal-lines.ts` (reuse, no fork). Typing in Debits clears Credits on
   the same row, as the journal grid does. Below the grid, live totals: Total debits, Total credits, and
   "Opening Balance Equity will be credited/debited X" when OBE is not in the grid, or "Out of balance by X" when it
   is (trial-balance mode). A/R and A/P rows show a note "checked against your imported open invoices/bills, not
   posted". Add lines / Clear all lines, as on the journal form.
3. **Review.** Calls dry-run and shows exactly what will post: the journal lines (with the OBE line marked),
   totals, the OBE amount and "Opening Balance Equity after posting", the A/R / A/P check table
   (Account, You entered, Imported open items, Difference), warnings, and blocking errors mapped back to grid rows
   (each error's `line` index → that row; Back goes to step 2 with the row highlighted).
   If `conflicts.count > 0`: a warning card "N transactions are already dated on or before {date} (earliest
   {date}, types ...)". **Post** then opens a confirm dialog that explains the double-count risk; the user must tick
   "I understand, post anyway" before the dialog's button enables; that sends `force: true`. The same dialog is used
   for an A/R / A/P difference (the engine only accepts it with `force`).
4. **Done.** "Opening balances posted" with the journal number `OPENING-BALANCE`, date and OBE amount; links:
   **View journal entry** (`/journal-entries/$id`), **Balance Sheet** report, back to **Import data** (`/migration`).

### Existing journal (re-entry)

The engine upserts one journal per migration `source`, so posting again edits it. The probe dry-run on step 1
(`lines: []`, chosen date) returns `journal_id`. When it is non-null the wizard shows a banner "Opening balances
were already posted (journal #OPENING-BALANCE). Posting again replaces that entry." and pre-fills step 1-2 from
`GET /api/manual-journals/{id}` (existing route; date → conversion date, entries → rows, minus the OBE line the
engine added). The final Post button reads **Replace opening balances**.

## Engine endpoints (exact, from `Migration.controller.ts`)

Global prefix `/api`, controller `ob/migration`. Note: the paths are `/api/ob/migration/opening-balances...`
(the brief's `/api/ob/opening-balances` drops `migration`).

| Step              | Call                                                            | Body (snake_case on the wire)                                                                                               |
| ----------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1 probe, 3 review | `POST /api/ob/migration/opening-balances/dry-run` (200)         | `{ conversion_date: "2025-12-31", lines: [{ account_id: 12, debit: 10000, credit: 0 }], force?: bool, source?: "qbo-csv" }` |
| 3 post            | `POST /api/ob/migration/opening-balances` (200)                 | same body                                                                                                                   |
| 1                 | `GET /api/closing-date` (existing `engineSource.closingDate()`) | -                                                                                                                           |
| 2                 | accounts: existing `q.accounts()` (read only)                   | -                                                                                                                           |
| 1 prefill, 4      | `GET /api/manual-journals/{id}`                                 | -                                                                                                                           |

Dry-run response (camelised by `request()`): `conversionDate, source, journalId, tbMode, lines[{accountId,
accountName, debit, credit}], totalDebit, totalCredit, openingBalanceEquity, expectedOpeningBalanceEquityBalance,
skipped[{accountId, accountName, provided, imported}], conflicts{count, earliestDate, types[]}, errors[{code,
message, line?}], warnings[]`. Post adds `posted, created, journalId, previousJournalId`.

Errors the UI maps: `CONVERSION_DATE_INVALID` (400) → date field; `OPENING_BALANCES_INVALID` (400, carries the
dry-run response) → review errors; `CONVERSION_DATE_AFTER_TRANSACTIONS` (409) → re-open the force dialog (only if
the conflict appeared after the review); `OPENING_BALANCE_EQUITY_NOT_FOUND` → page error; closing date
`CLOSING_DATE_WARNING` → confirm then retry with header `x-closing-date-acknowledge: true`;
`CLOSING_DATE_PASSWORD_REQUIRED` / `_INVALID` → password prompt, retry with `x-closing-date-password`;
`TRANSACTIONS_DATE_LOCKED` → hard error ("pick a later date or change the lock"). Plan error codes inside
`errors[]`: `ACCOUNT_NOT_FOUND`, `ACCOUNT_NOT_BALANCE_SHEET`, `OPENING_BALANCES_UNBALANCED`, `NO_OPENING_BALANCES`,
`AR_AP_MISMATCH`, debit-and-credit-on-one-line, repeated account.

Permission: both routes need ManualJournal **Create** and **Edit**. The page and the hub link are gated with
`lib/permissions.ts` (read-only for us; arriving via PR #31): the user needs both abilities on `ManualJournal`,
otherwise the route shows a "You need permission to create and edit journal entries" panel and no form.

### Engine gaps

- **None blocking.** The two routes are enough.
- _Optional, not requested:_ a `GET` for the current opening balance (input lines + date) would avoid rebuilding
  the grid from the posted journal. Rebuilding loses one fact: in trial-balance mode the user's own OBE line and
  the plug look the same. The wizard treats any OBE entry as the user's OBE row when the journal balances without a
  plug, which is always true for a posted journal, so a re-entry always opens in trial-balance mode. Acceptable for
  v1; flag if reviewers disagree.
- **Web gap (not engine):** `data/engine/http.ts` `request()` takes no headers, and no web screen sends the
  closing-date override headers yet. `openingBalances.ts` calls `api.POST` (from `lib/api/client.ts`) itself for
  the post, with `parseApiError` and `camelize`, so `http.ts` gets only the ObPath block.

## Accounting rules the UI respects

- **Money is integer cents** in the UI (`Cents`, `parseMoney`, `formatMoney`, `<Money>`). Live totals sum cents;
  no float arithmetic. The wire takes decimal numbers, converted once with `centsToNumber`; responses come back
  through `toCents`. The engine recomputes everything; the UI preview is advisory and the review step shows the
  engine's figures, not the UI's.
- **The entry always balances**: without an OBE row the difference goes to Opening Balance Equity (shown, not
  editable); with an OBE row (trial-balance mode) Next is disabled until debits = credits.
- One amount per row (debit or credit), one row per account, balance-sheet accounts only: enforced in the grid
  (picker filter, duplicate account error) and re-checked by the engine.
- Re-posting edits the same journal; the UI never deletes it. No "delete opening balances" action (posted entries
  are reversed, not deleted; a user who needs that uses Reverse on the journal entry).
- Closing date and earlier-dated transactions are never bypassed silently: each needs an explicit confirm.

## Files (agreed layout with the M1 import team)

New, ours:

- `packages/web/src/data/engine/openingBalances.ts` + `openingBalances.test.ts` (stubbed `fetch`, pins paths, snake
  body, headers on retry).
- `packages/web/src/features/opening-balances/`: `OpeningBalancesPage.tsx` (wizard + step bar), `BalancesGrid.tsx`,
  `ReviewStep.tsx`, `ForceConfirmDialog.tsx`, `opening-balances-logic.ts` (+ `.test.ts`: totals, plug, TB-mode
  check, row errors, prefill from a journal), `types.ts`, `queries.ts` (query keys, probe/dry-run/post mutations),
  `mocks.ts` (sample-session source).
- `packages/web/e2e/opening-balances.spec.ts`.

Shared, append only: one contiguous `ObPath` block in `data/engine/http.ts`
(`'/api/ob/migration/opening-balances'`, `'/api/ob/migration/opening-balances/dry-run'`), one route block in
`router.tsx`. Not touched: `data/source.ts`, `data/queries.ts`, `data/types.ts`, `mocks/api.ts`,
`lib/permissions.ts`, nav/gear files (the hub owner links to us).

**Sample session:** `features/opening-balances/mocks.ts` implements the same interface on in-memory fixtures (a
cents-only plug and the A/R/A/P skip), with the "Sample data" badge. Invented account names only.

## Coordination with the M1 CSV import UI

1. The other team owns the hub at `/migration` (nav "Import data") and adds a link card to
   `/migration/opening-balances`. Until it lands the wizard is reachable by URL and from Settings (no nav edit by us;
   if a Settings link is needed it goes through the hub owner or a follow-up).
2. `router.tsx`: only our route block.
3. Data layer and mocks live in our own files (above); no methods on shared seams.
4. Reuse `Combobox`, `Input`, `accountTree`, `parseMoney`, journal-lines helpers; no forked or new shared components.
5. Permission gate from `lib/permissions.ts`, read only.

## Test plan

- Vitest (pure): `opening-balances-logic.test.ts` (cents totals, plug direction, TB-mode imbalance, duplicate
  account, debit-clears-credit, prefill drops the plug, `line` index → row mapping).
- Vitest (component, `src/test/render-route.tsx` + `stubEngine`): step flow; review shows engine figures; conflict
  card + force dialog sends `force: true` only after the tick; existing-journal banner + prefill; closing-date
  warning retries with `x-closing-date-acknowledge`; password prompt; permission denied panel; sample session.
- Playwright `e2e/opening-balances.spec.ts` against a live engine with a fresh company (`newCompany`), dev server on
  a port in 5200-5219 started with `--strictPort` (`WEB_BASE_URL=http://localhost:52xx`): enter the m1 worked
  example (Checking Dr 10,000.00, Savings Dr 2,500.00, Credit card Cr 800.00, Loan Cr 5,000.00), review shows
  OBE 6,700.00, post, check the Balance Sheet via API; then add an earlier expense and confirm Post needs the force
  dialog; re-run and confirm the same journal id is edited.
- Run `python scripts/evenbooks/accounting_invariants.py <api_base>` after e2e (no new invariant: no new rule).

## Acceptance criteria

1. `/migration/opening-balances` renders the four-step wizard; nothing posts before the user clicks Post.
2. Grid columns are Account, Debits, Credits, Description; picker lists only balance-sheet accounts.
3. All UI money math is integer cents (no `parseFloat`/float sums in the feature; reviewer greps).
4. Without an OBE row the review shows the engine's OBE line; with one, Next is blocked until balanced.
5. Review numbers come from the dry-run response, not UI math.
6. A/R and A/P rows are shown as "checked, not posted", with the difference table.
7. Conflicting earlier transactions or an A/R/A/P difference require the tick-box confirm; only then `force: true`.
8. Closing-date warn and password modes work via the A1 headers; a hard lock shows a clear error.
9. An existing opening journal shows the replace banner, pre-fills, and re-posting keeps the same journal id.
10. Users without ManualJournal Create+Edit see the permission panel and cannot post.
11. Only the agreed shared lines change (ObPath block, router block); no engine or upstream file changes.
12. Vitest, typecheck, lint, the e2e spec on a 5200-5219 `--strictPort` server, and the invariants all pass.

## Follow-ups

- Re-entry opens in trial-balance mode (accepted for v1): the posted journal can't tell a typed Opening Balance
  Equity row from the engine's difference line, so every journal line, OBE included, comes back as a grid row.
  A/R and A/P rows are not in the journal (they are only checked), so they don't come back either. The optional
  engine `GET` above would fix both.
- Done step: there is no Balance Sheet report screen yet, so the link goes to Reports; point it at the Balance
  Sheet when that screen lands. "Back to Import data" is a plain link to `/migration` until the hub route exists.
- The sample chart of accounts has no Opening Balance Equity account, so sample sessions show the difference on a
  sample-only OBE line and can't try trial-balance mode.
- The OBE account is found by name ("Opening Balance Equity", equity type) because the web account list carries
  no slug.
- No component test yet for a post that fails with 409 `CONVERSION_DATE_AFTER_TRANSACTIONS` after a clean review
  (transactions dated on or before the conversion date appear between review and post).
- `WizardLoader` silently drops posted-journal lines whose account isn't in the account list (deleted or not
  returned); show a notice so the user knows the re-entry grid is incomplete.
- The e2e spec should also check the Balance Sheet / report totals after posting, not only the journal.

## Out of scope

- The M1 CSV import UI and the `/migration` hub (other team).
- Pasting or uploading a trial balance file into the grid (later: reuse the M1 parser).
- Customer/vendor opening balances and inventory quantities on hand (open items and adjustments cover these).
- Multi-currency opening balances (engine is base currency only), class/location on opening lines.
- Engine changes, including the optional GET above.
