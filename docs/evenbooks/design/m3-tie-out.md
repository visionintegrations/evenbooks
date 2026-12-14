# M3 Tie-out report: compare Evenbooks reports with uploaded QuickBooks Online exports

Roadmap Milestone 6, row M3 (`ROADMAP.md` line "M3 Tie-out report"); PLAN.md phase 5 exit criterion "imports and ties
out to the cent". Status: implemented (branch ws/m3-tie-out). Code: `packages/server/src/modules/ob/TieOut/`, web
`packages/web/src/features/tie-out/`. Builds on M1/M2 (`design/m1-csv-import.md`, module `ob/Migration`).

## Problem

After a company is moved over with the M1 CSV importer and the M2 opening-balance journal, the user (or their
accountant) needs proof that the books match. No Intuit API credentials are available, so the QuickBooks side is the
report exports the user downloads from QuickBooks Online (Export to Excel/CSV) and uploads here. Five reports:
Trial Balance, Profit and Loss, Balance Sheet, A/R Aging Summary, A/P Aging Summary.

## Scope and non-goals

In scope: parse those five exports (CSV or XLSX, one report per file); run the matching Evenbooks report server-side
for the same dates and basis; match lines; show per-line and total differences in cents; save the run so it can be
reopened and exported; one invariant section.

Non-goals: fixing differences automatically (the user posts adjusting entries themselves); detail reports (General
Ledger, Transaction Detail by Account), comparison/multi-column period reports (only a single "Total" column);
class/location splits; multi-currency (home currency only, same limit as M1); the Intuit API path.

## Inputs and parser rules (`TieOut/parse/`)

Reuse `qbo/QboSheet.ts` (`readSheetMatrix`, zip-bomb guard, size/row/column limits) and `qbo/QboValues.ts`
(`cellText`, `normaliseHeader`, `isReportFooter`, `isTotalRow`, `splitFullName`, `parseQboDate`). New code is a
report-layout parser, since these exports are indented hierarchies, not flat lists.

1. **Title block.** Rows before the header are title rows: company name, report name, date line. The report name
   identifies the type (case-insensitive match against our own keyword list per report); a mismatch with the report
   the user picked is `TIEOUT_REPORT_TYPE_MISMATCH`. The date line is parsed into `as_of` or `from`/`to` (formats
   "As of <date>", "<date> - <date>", month-name and numeric forms via `parseQboDate`). Dates that differ from the
   chosen dates are a blocking warning (user may confirm with `accept_dates: true`).
2. **Header row.** First row whose first cell is empty or an account/contact label and whose other cells include a
   recognised column: TB `Debit`, `Credit`; P&L and BS `Total` (or one single amount column); aging `Current`,
   `1 - 30`, `31 - 60`, `61 - 90`, `91 and over`, `Total` (normalised by stripping spaces/dashes). A report with more
   than one amount column for P&L/BS (period columns) is `TIEOUT_MULTI_COLUMN_UNSUPPORTED`.
3. **Basis.** The footer line "Cash Basis" / "Accrual Basis" (already matched by `isReportFooter`) sets `basis`;
   absent means accrual. The Evenbooks report is run with the same basis. Footer timestamp rows are skipped.
4. **Rows.** Each row gets a `label`, an `indent` depth (XLSX: leading spaces or cell indent; CSV: leading spaces) and
   amounts. Classified as:
   - _section heading_: label, no amounts (e.g. "Income", "Current Assets") - pushed on a section stack, not compared;
   - _total row_: `isTotalRow` ("Total ...") - kept as a QuickBooks subtotal, compared only at the report-total level
     and for the named sections we map (below), never as an account line;
   - _computed row_: fixed labels that are not accounts (gross profit, net operating income, net other income, net
     income, total liabilities and equity) - compared to the Evenbooks equivalent;
   - _account/contact line_: anything else with an amount.
     A parent account appears both as a heading (with children) and with its own amount on a line; the parser keeps the
     parent's _own_ amount line, and the "Total <parent>" row is checked against parent + children.
5. **Names.** Accounts may be `Parent:Child` full names (TB) or indented children (P&L/BS); both resolve to the full
   path (`Parent:Child:Grandchild`) using the indent stack. A leading account number is split off when the label
   matches `^(\d[\d.-]{0,19})\s+(.+)$` or `^(.+?)\s+\((\d[\d.-]*)\)$` and the number also exists in the file's column
   or in Evenbooks codes; otherwise the label is kept whole (names like "2024 Taxes" stay intact).
6. **Numbers.** A new strict `parseMoneyToCentsBig(text): bigint | null` (string-based, no `Number()` multiply):
   strips currency symbol, thousands commas, spaces and non-breaking spaces; `(1,234.56)` and `-1,234.56` and
   trailing `-` are negative; empty or `0.00` is zero; at most 2 decimals, more is `TIEOUT_BAD_AMOUNT`. XLSX numeric
   cells are read through their formatted text (`w`) when present, else `value.toFixed(2)` then the same parser, so
   no float arithmetic survives past the cell. Any other text in an amount column is a row error.
7. **Bounds.** Same limits as M1 (10 MB file, 100 MB inflated, 50,000 rows, 200 columns) plus a 20-level indent cap.

## Evenbooks side (server-side calls, no HTTP hop)

`TieOutReportsService` calls the engine services that the existing `ob` modules already reuse:
TB `TrialBalanceSheetService.trialBalanceSheet`, P&L `ProfitLossSheetService`, BS `BalanceSheetInjectable`
(already exported), A/R and A/P via `ARAgingSummaryService` / `APAgingSummaryService` with
`agingDaysBefore: 30, agingPeriods: 3` so buckets line up with the five QuickBooks columns. Upstream touch: add the
TB and aging services to their modules' `exports` (one line each; log in `UPSTREAM_DIFF.md`). Queries pass
`noneZero: false`, `basis`, dates, home currency, raw (unformatted) amounts.

Engine amounts are JS numbers over `decimal(13,3)` columns. Each value is converted once with
`toCents(n) = BigInt(Number(n).toFixed(3).replace('.', ''))`, then rounded half away from zero to cents; all sums are
done in `bigint` cents. A sub-cent residue on any account (third decimal not zero) is reported as an info note,
because QuickBooks only stores cents.

## Matching (per report)

Accounts (TB, P&L, BS), in order, first hit wins; each Evenbooks account is matched at most once:

1. **M1 mapping**: `ob_external_ids` rows with `entity_type = account` and the migration `source`
   (default `qbo-csv`, chosen in the form) where `external_id` (the full name M1 used as natural key) equals the
   normalised QuickBooks full path. This is the persisted mapping M1 already writes; no new mapping table.
2. **Exact full name**: case/space-insensitive equality with the Evenbooks account's full `Parent:Child` path, then
   leaf name if unique.
3. **Account number** equal to the Evenbooks account `code`.
4. **Manual**: the result lists unmatched lines on both sides; the user can pick an Evenbooks account for a
   QuickBooks line and re-run. Manual picks are saved with the run (and, opt-in, written back as an external id with
   the same source so the next run and later M1 commits use them).
   Fixed equivalences: QuickBooks "Opening Balance Equity" / "Retained Earnings" / "Net Income" to the engine's
   OBE account, retained-earnings account and computed net income (BS and TB). Contacts (aging): external id
   `customer` / `vendor` with the source, then exact display name (sub-customer `Parent:Child` as in M1).

## Comparison

Per matched line: `qbo_cents`, `evenbooks_cents`, `diff = evenbooks - qbo`, status `match` (diff 0) / `diff`.
Sign rules: TB as Debit and Credit columns, net to `debit - credit` on both sides; P&L and BS as presented (income,
liability and equity positive). Aging compares six columns per contact. Unmatched lines with a non-zero amount are
failures; zero-amount unmatched lines are listed but do not fail. Totals compared: TB total debits and credits; P&L
total income, COGS, expenses, other income/expense and net income; BS total assets, liabilities, equity, and that the
uploaded BS itself balances; aging per-column totals. A report **ties** only when every line and total diff is 0
and no non-zero line is unmatched. Tolerance is fixed at 0; no setting.

## API (module `ob/TieOut`, under `/api/ob/tie-out`)

| Method | Path                   | Body / query                                                                                                                                                                          | Permission                                                                                       |
| ------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| POST   | `/runs`                | multipart `file`, `report` (`trial-balance` \| `profit-loss` \| `balance-sheet` \| `ar-aging` \| `ap-aging`), `from_date`, `to_date` or `as_of`, `basis?`, `source?`, `accept_dates?` | Report View; Manual Journal Create + Edit                                                        |
| GET    | `/runs`                | `?report=&page=` (newest first, 50 per page)                                                                                                                                          | Report View                                                                                      |
| GET    | `/runs/:id`            | full result                                                                                                                                                                           | Report View                                                                                      |
| PUT    | `/runs/:id/mappings`   | `{ lines: [{ qbo_key, account_id \| contact_id \| null }], save_as_external_id? }`, re-computes                                                                                       | Report View; Manual Journal Create + Edit; Customer/Vendor/Account Edit if `save_as_external_id` |
| GET    | `/runs/:id/export.csv` | result as CSV                                                                                                                                                                         | Report View                                                                                      |
| DELETE | `/runs/:id`            | removes a saved run (it is not accounting data)                                                                                                                                       | Report View; Manual Journal Create + Edit                                                        |

Result: `{ id, report, dates, basis, ties, totals: [...], lines: [{ qbo_key, qbo_label, section, account_id?,
contact_id?, match_rule, qbo, evenbooks, diff, status }], unmatched_qbo: [...], unmatched_evenbooks: [...],
warnings: [...] }`, money as decimal strings (`"1234.56"`), never floats. Error codes follow M1 style
(`TIEOUT_*`, 400). The upload is parsed in memory and discarded; only the parsed lines are stored.

## Storage: one table (tenant migration `2026121xxxxxxx_ob_tie_out_runs.ts`)

`ob_tie_out_runs`: `id`, `report`, `from_date`, `to_date`, `basis`, `source`, `file_name` (max 255, sanitised),
`file_sha256`, `qbo_lines` (json, the parsed QuickBooks lines in cents as strings), `manual_mappings` (json),
`result_summary` (json: ties, totals, counts), `ties` boolean, `created_by`, timestamps. The Evenbooks side is
re-computed on every GET (books may change after the run), and the stored summary shows "at run time" next to
"now". Tenant DB per organisation, so isolation comes from the existing tenancy layer; no cross-tenant id lookups.

## Web screen (`/tie-out`, linked from Gear > Tools and from the end of the Import data flow)

Familiar flow, own wording and styling:

1. **Set up**: report picker (five tiles), date fields prefilled from the M2 conversion date (as-of for TB, BS and
   aging; year-to-date range ending there for P&L), basis toggle, file drop zone with "how to export" hint written by
   us. Upload shows the parsed title/dates/basis for confirmation.
2. **Results**: header badge "Ties to the cent" or "N differences"; tabs All / Differences / Unmatched; table columns
   Account (or Customer/Vendor), QuickBooks, Evenbooks, Difference, Match rule; section grouping mirrors the
   uploaded report; totals at the bottom. Unmatched rows get a combobox (existing `ui/combobox`) to map and re-run.
3. **Drill-down**: account names link to the Evenbooks report for the same dates (P&L page exists at
   `/reports/profit-and-loss`; others link to the account register or the classic report until their new pages
   land). Export CSV button; recent runs list.
   Data via a `data/engine/tieOut.ts` client; vitest for the view model.

## Tests

- **Parser unit tests (Jest)** with fixture files we write ourselves under `ob/TieOut/parse/__fixtures__/`
  (fictional company "Sample Bakery Co."): each report as CSV and XLSX; parentheses, minus and trailing-minus
  negatives; commas and currency symbols; nested sub-accounts via indent and via colon paths; "number name" and
  "name (number)" labels; a parent with its own amount; section headings and Total rows; cash vs accrual footer;
  multi-column rejection; wrong report type; over-limit and malformed amounts; formula-looking cells.
- **Matcher/comparer tests**: rule order, one-to-one constraint, fixed equivalences, sign rules, bigint sums,
  sub-cent residue note, tie/no-tie decision.
- **Controller tests**: permissions, limits, error codes, export escaping.
- **E2E (Playwright, packages/web)**: import M1 fixtures, upload a tying TB, see "Ties to the cent"; upload a BS with
  one changed amount, see one difference, map an unmatched line, re-run.

## Invariant check (`# --- M3 --- tie-out` in `accounting_invariants.py`)

Reuses `m1_new_company`, `m1_multipart` and the M1 fixtures. New fixtures `scripts/evenbooks/fixtures/qbo/reports/`
(`trial_balance.csv`, `profit_and_loss.csv`, `balance_sheet.csv`, `ar_aging.csv`, `ap_aging.csv`) hand-built to
match the M1/M2 worked example (assets 14,000.00, liabilities 6,250.00, OBE 7,750.00, A/R 1,500.00, A/P 450.00).
Checks: each of the five runs returns `ties: true` with zero unmatched non-zero lines; a copy of the TB with one
amount changed by 0.01 returns exactly one diff of 0.01 and `ties: false`; the run's Evenbooks totals equal the
engine report endpoints called directly (`/reports/trial-balance-sheet`, etc.); creating a run posts nothing (TB
and journal counts unchanged); a cross-company GET of a run id returns 404.

## Security

Upload limits and zip guard from M1; MIME/extension check (csv, xlsx only); parse in memory, never written to disk.
CSV export escapes formula injection: any cell starting with `=`, `+`, `-`, `@`, tab or CR is prefixed with `'`
(amounts are emitted as plain numbers, so a negative amount is exported unquoted by type, not by text). Labels
from uploads are rendered as text only in the web app. Runs are tenant-scoped; `created_by` recorded; json columns
capped (50,000 lines). Rate: one run in progress per user (409 `TIEOUT_BUSY`).

## Acceptance criteria

1. Each of the five QuickBooks export types parses from CSV and XLSX fixtures, with title, dates and basis detected.
2. Parentheses/minus/trailing-minus negatives, commas, currency symbols, Total rows, section headings, colon paths,
   indented sub-accounts and "number name" labels are handled, each covered by a unit test.
3. No float arithmetic on money: parser and comparer use bigint cents; API returns decimal strings.
4. Matching order is M1 external id, exact name, number, manual; each line reports which rule matched.
5. Unmatched lines on both sides are listed; manual mappings re-compute the run and can be saved as external ids.
6. A report ties only with zero diff on every line and total and no non-zero unmatched line.
7. Evenbooks figures come from the existing engine report services with the same dates and basis.
8. Endpoints under `/api/ob/tie-out` enforce Report View and tenant isolation; limits return `TIEOUT_FILE_TOO_LARGE`.
9. One table `ob_tie_out_runs` with a reversible migration; no change to ledger tables; a run posts nothing.
10. CSV export is formula-injection safe.
11. Web `/tie-out` set-up and results screens work end to end, with drill-down links and the unmatched mapper.
12. `# --- M3 ---` invariant section passes on a live stack, plus the existing suite; Playwright e2e passes.
13. Upstream edits (module exports) are logged in `UPSTREAM_DIFF.md`; no QuickBooks text or trade dress copied.

## Open questions

- Is a third-decimal residue in engine amounts possible after import, and should it fail the tie rather than note it?
- Does the engine's "Net Income" / retained-earnings presentation on the BS match QuickBooks for a mid-year
  conversion, given M2 posts balance-sheet accounts only (no YTD P&L)? The P&L tie may only be meaningful for
  periods after the conversion date.
- Drill-down targets for TB, BS and aging until their new web pages exist: classic UI links or account register?
- Should the XLSX parser trust cell indent styles, or only leading spaces (CSV and XLSX exports may differ)?

## Decisions (2026-12-13)

Resolutions of the open questions above, as built.

1. **Sub-cent residue.** A non-zero third decimal in an engine amount is reported as a note on the line, not a
   failure. Each engine amount is converted once to thousandths (`toFixed(3)`, exact as bigint), own amounts are
   computed in thousandths (parent total minus direct sub-account totals), then rounded **half to even** to cents.
   Comparison is in whole cents; tolerance is 0. (The draft said "half away from zero"; half-even is what is built.)
2. **Mid-year conversions.** M2 posts balance-sheet balances only, so a P&L tie-out is valid only for periods that
   start after the conversion date. The set-up screen warns when the P&L start date is on or before the conversion
   date (from `GET /api/ob/tie-out/context`), and the run result carries the same warning. On the balance sheet,
   Retained Earnings and Net Income are compared as two lines when both agree; when the presentations differ they
   are compared as one combined equity line ("Retained Earnings + Net Income"). Total equity is always compared.
3. **Drill-down.** P&L lines link to `/reports/profit-and-loss` with the run's dates as search params (that page
   does not read them yet). TB and BS lines are meant to link to the matched account's register; the web app has no
   register route yet, so they link to `/chart-of-accounts`. A/R aging lines link to `/customers/<id>`; A/P aging
   lines have no link (no vendor detail page). The link builder is one function in the web app
   (`packages/web/src/features/tie-out/drillDown.ts`) so it can later point at the C3 report-centre routes (open
   PR #22); nothing here depends on that PR.
4. **Entry point.** A link to `/tie-out` from the Reports area and the gear menu. There is no `/import` route yet,
   so the link from the end of the import flow is a follow-up (`KNOWN_ISSUES.md`).
5. **XLSX nesting.** Follows M1's `QboSheet`: nesting comes from leading spaces in the label cell (and from the
   label sitting in a later column). Cell indent styles are not read; that is a follow-up.

### Other differences from the draft

- Aging runs use `agingPeriods: 4` (not 3) with `agingDaysBefore: 30`, so the engine returns Current plus 1-30,
  31-60, 61-90 and an open-ended 91+ bucket, the five columns of the export.
- Trial balance lines are netted to `debit - credit` on both sides and shown on the side they fall; the TB total is
  compared as total debits and total credits of those nets. The upload must balance on its own (TB and BS); if it
  does not, the run does not tie and says why.
- Only the named report totals are compared (TB total; P&L income, COGS, gross profit, expenses, net operating
  income, other income, other expenses, net other income, net income; BS assets, liabilities, equity, liabilities
  and equity; aging per-column total). Intermediate subtotals ("Total Bank Accounts", "Total <parent>") are not
  compared separately: every line under them is.
- Manual picks are applied first (they are explicit), then M1 external id, fixed equivalences (Opening Balance
  Equity, Retained Earnings by slug), exact full name, unique leaf name, account number.
- When manual picks are saved as external ids, the key is the TB label / aging path (full names); for P&L and BS
  lines it is the line name, because section headings and parent accounts cannot be told apart in those exports.
- Zero-amount Evenbooks accounts that QuickBooks does not list are not shown as unmatched; non-zero ones are, and
  fail the tie.
- `GET /api/ob/tie-out/context` returns the M2 conversion date for the set-up screen.
- Unit tests generate the XLSX variants from the CSV fixtures in the test (no binary fixtures in git). The
  Playwright flow from "Tests" is not built; the server e2e spec (`packages/server/test/ob-tie-out.e2e-spec.ts`)
  and the `# --- M3 ---` invariant section cover the end-to-end path.
- **Engine aging finding.** The engine's A/R and A/P aging summaries put open items into buckets by days overdue as
  of _today_, not as of the report date (`SaleInvoice.overdueDays` / `Bill.overdueDays` use `moment()`, and
  `dueBillsFromDate` calls `notOverdue` without the date). So an aging tie-out for a past date shows bucket
  differences even when the per-contact totals agree. The tie-out reports this honestly; it does not work around
  it. The invariant compares the aging exports as of today. Logged in `KNOWN_ISSUES.md`; the upstream fix is a
  follow-up (it changes the engine aging report and its specs).
