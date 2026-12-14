# B4b: Fiscal year and year-end close

Roadmap B4 (year-end part), gap row C10, risk 15 ("Year-end and Retained Earnings").

## Problem

The engine stores a fiscal year start month (`fiscal_year` in tenant metadata, `PUT /organization`) but nothing
reads it. Its Balance Sheet shows one **Net Income** line that is the **cumulative** income minus expenses since the
first transaction, and **Retained Earnings** shows only what was posted to it. A QuickBooks Online user expects the
opposite split: Net Income for the **current fiscal year to date**, and Retained Earnings that already contains every
earlier fiscal year's profit. Totals agree, but the two lines don't tie out to an imported QuickBooks Balance Sheet.
Report date presets are calendar-only, and there is no settings screen for the fiscal year or closing the books.

## How QuickBooks Online behaves (UX_PARITY_SPEC §792, glossary)

- Account and settings, Advanced, Accounting: **First month of fiscal year** and **Close the books** (closing date,
  warn-only or warn-and-password). The fiscal year drives the "This fiscal year", "This fiscal year-to-date" and
  "Last fiscal year" report periods.
- There is no closing journal entry. At the first day of a new fiscal year the P&L starts from zero and the Balance
  Sheet moves the previous year's profit into Retained Earnings automatically. Equity shows Retained Earnings and
  Net Income as separate lines.
- Changing the first month of the fiscal year re-cuts the reports at once. Nothing is reposted.

## Decision: a virtual closing entry applied in the Balance Sheet only, never posted

We follow QuickBooks and the GAP_ANALYSIS recommendation ("a presentation layer in `ob/` rather than posting closing
entries"). Posting real closing entries was rejected because:

- the engine's P&L, trial balance and A1 void all assume income and expense accounts carry their full history;
  a posted closing entry would zero them in every multi-year P&L and break the A1 same-date reversal reading;
- changing the fiscal year month or backdating a transaction into a closed year would need the closing entries to be
  reposted, which is exactly the fragility QuickBooks avoids;
- an imported QuickBooks file has no closing entries either, so the ledgers stay comparable row for row.

**Mechanism.** The Balance Sheet builds every figure from per-account debit/credit sums through a date (closing
totals) or grouped by day/month/year (date-period columns). An `ob` hook adjusts those sums inside the Balance
Sheet repository only. For each fiscal-year start `F` it adds, **in memory**, one balanced virtual entry dated `F`:
each income and expense account is reversed by its activity in the fiscal year that ended the day before `F`, and
the total goes to the Retained Earnings account (slug `retained-earnings`). Because the entry is balanced and dated,
every column type comes out right with no further changes: the as-of total, the opening balance of a date-period
range, each period column, previous year and previous period. The P&L, trial balance, general ledger and every other
report never see it.

Result for a Balance Sheet as of date `d` whose fiscal year started on `C`:

- **Net Income** = income − expenses dated `C` … `d` (equals the P&L for "this fiscal year-to-date").
- **Retained Earnings** = amounts posted to Retained Earnings through `d` + net income of everything dated before `C`.
- Total equity and the balance check are unchanged, because the virtual entry balances.

If the tenant has no `retained-earnings` account (it is a seeded, non-deletable account, so this is corruption) the
hook leaves the engine's figures alone and logs a warning.

## Data model

None. The fiscal year start month stays in tenant metadata (`fiscal_year`, a lower-case month name). The closing
date is A1's `ob_closing_date` and the engine transactions lock.

## API (`packages/server/src/modules/ob/YearEnd/`)

- `GET /api/ob/fiscal-year?date=YYYY-MM-DD` (default today): `{start_month (1-12), start_month_name,
this_fiscal_year: {from, to}, last_fiscal_year: {from, to}, this_fiscal_year_to_date: {from, to}}`.
- `PUT /api/ob/fiscal-year {start_month: 1-12}`: writes `fiscal_year` metadata. Needs Preferences/Mutate. Audit-logged
  as `fiscal_year_changed` (old and new month). `400 INVALID_FISCAL_YEAR_START_MONTH` outside 1-12.
- `GET /api/ob/year-end/equity?as_of=YYYY-MM-DD&accounting_basis=accrual|cash`: the equity split used by the
  invariants and the web app: `{as_of, fiscal_year_start, retained_earnings_posted, prior_years_net_income,
retained_earnings, net_income, cumulative_net_income}`. Amounts are decimal strings (3 places, the ledger's scale).
  Optional `branches_ids` (repeat or comma-separated) narrows it to the same branches as a branch-filtered Balance
  Sheet; without it the figures cover the whole company.
- Close the books: reuse A1 `GET/PUT/DELETE /api/closing-date`. No new endpoint.

Money: ledger sums are converted to integer thousandths (BigInt) from their decimal strings, added and subtracted as
integers, and only turned back into the engine's number type for the virtual rows. No float arithmetic.

## Worked example

Fiscal year starts **April**. Posted: invoice 1,000 on 2026-02-10 (FY ending 2026-03-31), expense 300 on 2026-03-05,
invoice 500 on 2026-05-01. Balance Sheet as of 2026-06-30, fiscal year start `C` = 2026-04-01.

Virtual entry dated 2026-04-01 (not posted):

| account           | debit | credit |
| ----------------- | ----- | ------ |
| Sales             | 1,000 |        |
| Office expenses   |       | 300    |
| Retained Earnings |       | 700    |

Equity: Retained Earnings 700, Net Income 500 (engine alone: Retained Earnings 0, Net Income 1,200). Total equity
1,200 either way. P&L "this fiscal year-to-date" (2026-04-01 … 2026-06-30) = 500 = Net Income.

## Fiscal-year arithmetic (`FiscalYear.ts`, mirrored in `packages/web/src/lib/fiscal-year.ts`)

- Start of the fiscal year containing `d`: day 1 of the start month, in `d`'s year if `d`'s month ≥ start month,
  otherwise the year before. End: the last day of the month before the start month, one year later.
- Leap years: a March start ends on 29 February in leap years (2028-02-29) and 28 February otherwise; the end is
  always computed as "last day of month", never "start + 365 days".
- Pure integer date maths on `YYYY-MM-DD` strings (UTC), so server time zone can't shift a boundary.

## Edge cases

- **Changing the start month**: reports re-cut immediately (Net Income vs Retained Earnings move, totals don't).
  Nothing is reposted, so it is safe even with a closing date set; it is audit-logged.
- **First partial year**: a company that starts mid fiscal year simply has no activity before its first boundary;
  the virtual entries for earlier boundaries are empty and skipped.
- **Leap years**: see above. A February fiscal year end works for both 28 and 29 February.
- **Non-January year with date-period columns**: the virtual entry lands in the column that contains `F` (for month
  columns, the month of `F`; for year columns the engine already treats a calendar-year bucket as its 1 January).
- **Retained Earnings sub-accounts**: the virtual amount goes to the `retained-earnings` account itself; the engine
  rolls it up into any parent as usual.
- **Cash basis and branches**: the hook re-uses the report's own filters (basis, branches), so a cash-basis or
  branch-filtered Balance Sheet splits on the same rows it shows.
- **Backdated entry into a closed year**: needs A1's closing-date override; once posted it flows into Retained
  Earnings automatically on the next report.
- **Trial balance**: QuickBooks applies the same roll-forward there. Not in this slice (the hook is ready to reuse;
  see KNOWN_ISSUES).

## Web (`packages/web`)

- `features/settings/AccountingSettingsSection.tsx` (route `/settings/accounting`): first month of fiscal year, and
  Close the books (closing date, warn or warn-plus-password, password field, clear). All calls go through `ds()`; the
  sample-data source keeps the values in memory. Built as a standalone section so the Account and settings screen
  (M3 slice 3) can embed it in its Advanced tab.
- Report periods: `lib/fiscal-year.ts` computes "This fiscal year", "This fiscal year-to-date" and "Last fiscal
  year" from the company's start month; the P&L period list adds them. Kept to a few lines so C3's report centre can
  adopt the same helper.
- Wording is our own; no QuickBooks help text or tooltips.

## Test plan

- Jest: `FiscalYear.spec.ts` (start/end for every start month, leap and non-leap February, year before/after),
  `fixed.spec.ts` (decimal string ⇄ thousandths), `YearEndLedger.spec.ts` (virtual rows for closing totals and for
  grouped month/year periods across one and two boundaries, balance, no retained-earnings account, zero activity),
  `YearEnd.controller` validation.
- `accounting_invariants.py`, new `# --- B4 year-end ---` section on a fresh org with an April fiscal year: Balance
  Sheet balances as of a date after the boundary; Retained Earnings = cumulative prior-year net income (posted RE +
  prior-year P&L); Balance Sheet Net Income = P&L for this fiscal year-to-date (P&L resets); changing the start month
  moves the split but not total equity; date-period (month) columns agree with as-of figures.
- Web: vitest for `lib/fiscal-year.ts`, the engine source calls, and the settings section; Playwright
  `e2e/year-end.spec.ts` (set April, set a password closing date, see fiscal presets).

## Upstream files touched

- `FinancialStatements/modules/BalanceSheet/BalanceSheetRepository.ts`: an optional injected hook that may append
  virtual rows to `closingAccountsTotal` and `accountsDatePeriods` results (about 20 lines).
- `App/App.module.ts`: registers `ObYearEndModule`.
- `i18n/en/audit_log.json`: the `fiscal_year_changed` label (Evenbooks-owned keys in an upstream file).
