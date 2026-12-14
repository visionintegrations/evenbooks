# C2-web: Sales tax screens

Web UI for the C2 engine (`/api/ob/sales-tax`, [c2-sales-tax.md](c2-sales-tax.md)). Spec: `UX_PARITY_SPEC.md`
section 1.3 row 8 (Taxes hub → Sales tax) and the Sales tax reports row. Our own words throughout; only the standard
terms (Sales tax, Agency, File return, Tax payment) match QBO.

## Navigation and routes

The Taxes hub's **Sales tax** link (`nav.ts`) loses its `planned` flag. Every screen shares a header with link tabs
(Overview · Payments · Rates · Liability report), like the hub pages of other features.

| Route                     | Screen                                                                  |
| ------------------------- | ----------------------------------------------------------------------- |
| `/sales-tax`              | Overview: one row per agency                                            |
| `/sales-tax/agencies/$id` | Agency returns: its periods; `?period=YYYY-MM-DD` opens the return view |
| `/sales-tax/payments`     | Payments and adjustments, with Void                                     |
| `/sales-tax/rates`        | Single rates (assign agency) and combined rates (create/edit)           |
| `/sales-tax/liability`    | Liability report (date range, accrual/cash)                             |

**Overview** columns: Agency, Period, Amount owed, Due (estimate), Status, Action ("File return" / "View return",
▾ Record payment, Record adjustment, Edit agency). The period shown is the oldest unfiled period that has ended,
else the running one. Status: **Filed** (period filed), **Upcoming** (period not over yet), **Due** (over, before the
due date), **Overdue** (after it). The engine has no due date, so the UI estimates the 20th of the month after the
period ends and says so. Empty state invites adding the first agency.

**Agency form** (dialog): Name, Filing frequency (monthly/quarterly/annual), Start date (1st of a month), Reporting
method (accrual/cash), Registration no., Active (edit only). The engine locks frequency/start once there is activity
and the method once a period is filed; those errors show next to the form.

**Return view** (panel on the agency page): period dates, Tax collected, Adjustments, Payments, **Net owed**, and
the amounts frozen at filing when filed. Purchase tax is shown only as a note: the engine reports it company-wide,
not per agency. Actions: File return (confirm), Unfile, Record payment, Record adjustment.

**Tax payment form** (dialog): Period, Payment date, Amount (defaults to owed), Pay from (bank/cash account), Ref
no., Memo, "Also file this return" (only for roles that can file). As in the engine, a payment can go to any started
period, filed or not (file, then pay), and can be voided in a filed period; adjustments, and voiding them, need an
unfiled period. The overview's total owed adds every period's engine amount, so filed-but-unpaid returns count. **Adjustment form**: Period, Date, Reason (prior-period correction, credit,
penalty/interest, other), Increase/Decrease owed + Amount, Account (income/expense), Memo.

## Code layout

Same seam as B1/B4: `data/engine/sales-tax.ts` (wire mapping, money via `toCents`/`centsToNumber`, camelCase
bodies like other `/api/ob` calls, paths added to `ObPath`), `mocks/sales-tax.ts` (sample data), `DataSource` +
`queries.ts` entries, and `features/sales-tax/` (pages + `sales-tax-logic.ts`: status, due date, current period,
form validation, friendly errors). Money is integer cents; parsing uses `parseMoney`.

**Permissions:** a shared `useCan()` / `can(subject, action)` (`lib/permissions.ts`) reads the role from
`GET /api/dashboard/boot`; `salesTaxAbilities` maps it to create (Add agency, new combined rate), edit (Edit agency,
assign rate, edit combined rate), file, pay, adjust and void, with the same pairs as the controller. While loading,
actions are hidden; if abilities can't be read, actions show and the engine's 403 is turned into a plain message.

**Errors** in our words: `SALES_TAX_PERIOD_FILED`/`TAX_PERIOD_FILED` (period already filed: unfile it or use the next
period), 403 (you need permission), `SALES_TAX_FEATURE_NOT_ENABLED` (turn on sales tax first), plus the agency/rate
codes.

## Tests

Vitest: money parse/format in the forms (cents, no floats), status + due-date derivation, current-period choice,
payment/adjustment/agency validation (amount > 0, date required), engine mapping with stubbed `fetch` (snake_case in,
camelCase bodies out), ability mapping, friendly errors. One Playwright smoke spec for the hub (pattern exists in
`packages/web/e2e`).

## Gaps (engine)

No due date or filing deadline per period; purchase tax not split per agency; no per-agency "current period"
summary (the UI calls `periods` once per agency).
