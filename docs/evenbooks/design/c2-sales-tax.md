# C2 Sales tax: agencies, combined rates, liability, filing periods, tax payments

Workstream C2 [T1, T2] in `ROADMAP.md`. Gap rows T1 and T2 in `GAP_ANALYSIS.md`. Engine/API only (no web UI).

## Problem

The engine has tax rates (`/tax-rates`), a `tax_rate_id` per invoice/bill line, and a per-rate liability summary
(`GET /reports/sales-tax-liability-summary`). Invoices credit the single seeded **Sales Tax Payable** account
(`slug tax-payable`, type `tax-payable`) with `tax_rate_id` on each GL row. Missing: tax agencies, combined rates
whose components are owed to different agencies, filing periods, a liability view by agency and period, and a way to
pay or adjust what an agency is owed.

## How QuickBooks Online behaves (UX_PARITY_SPEC §1.3 Taxes hub, §5 Sales tax reports, §7 default accounts)

- Every rate belongs to an **agency**. A **combined rate** (e.g. "Springfield 7.75%") is made of component rates
  (state 6.25% + county 1.50%), each owed to its own agency; the invoice shows one rate.
- Each agency has a **filing frequency** (monthly, quarterly, annual) and a start of its first filing period. The
  Sales tax centre lists the agency's periods with their status and amounts.
- **Record payment** for an agency's period: payment date, bank account, amount, memo; recording it files the return.
  **Adjustments** (prior-period error, credit, penalty/interest, other) increase or decrease what is owed and post to
  an income or expense account.
- **Sales Tax Liability Report**: per agency, tax collected, adjustments, payments and balance owed.
- Chart of accounts carries "Sales Tax Payable (per agency)".

## Decisions

- **Agency liability account.** The engine posts all sales tax to one Sales Tax Payable account. Evenbooks keeps that
  and attributes the balance to agencies through the `tax_rate_id` on each GL row (rate -> agency, combined rate ->
  components -> agencies). An agency's `liability_account_id` is that account (read-only in this release). Payments
  and adjustments debit/credit it. Per-agency sub-accounts would need the invoice GL changed (gap, noted below).
- **Combined rate** = an engine `tax_rates` row (so lines and items can pick it, rate = sum of components) plus
  component rows. Tax on a combined-rate line is split among components in proportion to the component rates, with
  largest-remainder rounding to the cent, so the parts always add up to the whole.
- **Payments and adjustments** are one Evenbooks document (`ob_tax_payments`, `type payment | adjustment`) against an
  agency and one of its filing periods. GL reference types `ObTaxPayment` and `ObTaxAdjustment`.
- **Period attribution.** Tax collected is dated by its GL date; payments and adjustments count in the filing period
  they are recorded against (not their payment date). Owed = collected + adjusted - paid.
- **Void** reverses and never deletes: reversing GL rows dated on the document date, note `Voided`; the document
  stays, `status voided`. There is no hard delete.
- Money is fixed-point: amounts are DECIMAL(13,3) in the DB and integer milli-units in code.

## Data model (tenant migration `20261216090000_ob_sales_tax.ts`)

- `ob_tax_agencies`: `id`, `name` unique, `filing_frequency` (`monthly|quarterly|annual`), `start_date` (first day
  of the first filing period, 1st of a month), `reporting_method` (`accrual|cash`, the default basis for its report),
  `registration_number`, `liability_account_id` FK accounts, `active`, timestamps.
- `ob_tax_rate_agencies`: `tax_rate_id` unique, `agency_id` FK. One agency per (component) rate.
- `ob_tax_rate_components`: `combined_tax_rate_id`, `component_tax_rate_id`, `rate` (snapshot DECIMAL(13,3)),
  `index`; unique (combined, component) named `ob_tax_rate_components_pair_unique` (knex's default name is 72
  chars, over MySQL's 64; a spec compiles the DDL and checks every identifier).
- `ob_tax_filings`: `agency_id`, `period_start`, `period_end`, `filed_at`, `filed_by`, snapshot `collected`,
  `adjusted`, `paid`, `owed`, `unfiled_at`, `unfiled_by`. Unfiling sets `unfiled_at` and keeps the row and its
  snapshot (audit trail). A stored generated column `active_flag` = `IF(unfiled_at IS NULL, 1, NULL)` sits in unique
  key `ob_tax_filings_active_unique` (agency, period_start, active_flag): any number of unfiled rows, one active
  filing per period (MySQL has no partial indexes). The agency row lock serializes file/unfile/adjust/void/edit.
- `ob_tax_payments`: `type`, `agency_id`, `period_start`, `period_end`, `date`, `amount` DECIMAL(13,3) (payments
  positive; adjustments signed: + increases owed, - decreases), `bank_account_id` (payment), `account_id`
  (adjustment), `reason` (`prior_period_error|credit|penalty_interest|other`), `reference_no`, `memo`,
  `currency_code`, `user_id`, `voided_at`, `voided_by`, `void_reason`, timestamps.
- No FK from these tables to `tax_rates`: the engine "edits" a rate by deleting the row and inserting a new one, so a
  subscriber keeps the mappings in step instead (see edge cases).

## API (module `modules/ob/SalesTax`, prefix `/ob/sales-tax`)

| Method | Path                                     | Notes                                                                                                  |
| ------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------ |
| GET    | `/agencies`, `/agencies/:id`             | list / detail (with its rates)                                                                         |
| POST   | `/agencies`                              | `{name, filing_frequency, start_date?, reporting_method?, registration_number?}`                       |
| PUT    | `/agencies/:id`                          | same fields + `active`; frequency/start locked once filed or paid                                      |
| GET    | `/rates`                                 | every engine rate with its agency, `is_combined`, components                                           |
| PUT    | `/rates/:taxRateId/agency`               | `{agency_id}` (null to unassign)                                                                       |
| GET    | `/combined-rates`, `/combined-rates/:id` | list / detail                                                                                          |
| POST   | `/combined-rates`                        | `{name, code, description?, component_ids: [taxRateId, ...]}` (2+)                                     |
| PUT    | `/combined-rates/:id`                    | name/code/description; components only while unused                                                    |
| GET    | `/liability`                             | report, see below                                                                                      |
| GET    | `/agencies/:id/periods`                  | `?from_date&to_date`; periods with status `open                                                        | filed` and amounts |
| POST   | `/agencies/:id/periods/file`             | `{period_start}` marks filed (snapshot amounts)                                                        |
| POST   | `/agencies/:id/periods/unfile`           | `{period_start}`                                                                                       |
| GET    | `/payments`, `/payments/:id`             | `?agency_id&type&include_voided` / detail                                                              |
| POST   | `/payments`                              | `{agency_id, period_start, payment_date, amount, bank_account_id, reference_no?, memo?, file_return?}` |
| POST   | `/adjustments`                           | `{agency_id, period_start, adjustment_date, amount, account_id, reason, memo?}`                        |
| POST   | `/payments/:id/void`                     | `{reason?}` voids a payment or adjustment                                                              |

**Liability report (for the report centre).** `GET /api/ob/sales-tax/liability` with optional query
`from_date=YYYY-MM-DD`, `to_date=YYYY-MM-DD`, `agency_id`, `basis=accrual|cash` (no dates = all time; basis defaults
to accrual). Headers as every engine route (`Authorization: Bearer`, `organization-id`). Permission: TaxRate View.
Response (snake_case, numbers are decimals in base currency):

```json
{
  "from_date": "2026-10-01",
  "to_date": "2026-12-31",
  "basis": "accrual",
  "agency_id": null,
  "agencies": [
    {
      "agency_id": 1,
      "agency_name": "State Revenue Dept (example)",
      "collected": 62.5,
      "adjusted": 0,
      "paid": 62.5,
      "owed": 0,
      "rates": [
        { "tax_rate_id": 10, "name": "State", "rate": 6.25, "collected": 62.5 }
      ]
    }
  ],
  "unassigned": { "collected": 0, "other": 0, "owed": 0, "rates": [] },
  "totals": { "collected": 77.5, "adjusted": 4, "paid": 62.5, "owed": 19 },
  "purchase_tax": 0,
  "ledger_balance": 19
}
```

- `collected`: net tax (credits - debits) on the agency's rates in the date range from sales documents. **Purchase
  tax is excluded**: tax on bills, bill payments (cash basis), vendor credits and their refunds does not reduce what an
  agency is owed, because US sales tax (the QBO-parity case) gives no input credit. Netting it would be VAT behaviour;
  a VAT/GST setting is a later decision. A combined rate's tax is split among its components (largest-remainder to the cent, on the range
  total). `rates` lists every simple/component rate assigned to the agency.
- `adjusted` / `paid`: live (not voided) adjustments / payments whose **filing period starts** within the range.
- `owed = collected + adjusted - paid` per agency. `unassigned`: rates with no agency, plus `other` = tax-payable rows
  with no rate (manual journals); `unassigned.owed = collected + other`.
- `totals.owed = totals.collected + totals.adjusted - totals.paid + unassigned.other`.
- `purchase_tax`: the Sales Tax Payable movement (credit - debit, usually negative) posted by those purchase documents
  over the range; the reconciling item between the agencies and the ledger. Null when `agency_id` is given.
- `ledger_balance`: Sales Tax Payable balance (credit - debit, all tax-payable accounts) over the same range; null when
  `agency_id` is given (then `unassigned` is empty and totals cover that agency). Over all time
  `totals.owed + purchase_tax == ledger_balance` (checked by the invariant script). Over a partial range
  `ledger_balance` is the **change** in the account over the range, not the amount owed (see Gaps).

**Periods** `GET /agencies/:id/periods` returns `{agency_id, agency_name, filing_frequency, basis, periods:
[{period_start, period_end, status: open|filed, filed_at, collected, adjusted, paid, owed, filed_amounts}]}`; amounts
use the agency's `reporting_method`; `filed_amounts` is the snapshot taken at filing (null when open).
**Payments** `GET /payments` returns `{payments: [...]}`, each with `status: posted|voided`.

Errors (400 unless noted): `TAX_AGENCY_NOT_FOUND` (404), `TAX_AGENCY_NAME_EXISTS`, `TAX_AGENCY_INACTIVE`,
`TAX_AGENCY_PERIODS_IN_USE`, `TAX_PERIOD_START_INVALID` (start not the 1st), `TAX_PERIOD_INVALID` (not one of the
agency's periods), `TAX_PERIOD_IN_FUTURE`, `TAX_PERIOD_FILED`, `TAX_PERIOD_NOT_FILED`, `TAX_RATE_NOT_FOUND` (404),
`TAX_RATE_IS_COMBINED`, `TAX_RATE_IN_USE`, `COMBINED_RATE_NOT_FOUND` (404), `COMBINED_RATE_COMPONENTS_INVALID`,
`COMBINED_RATE_IN_USE`, `COMPONENT_AGENCY_REQUIRED`, `COMPONENT_RATE_IN_COMBINED`, `TAX_PAYMENT_NOT_FOUND` (404),
`TAX_PAYMENT_ALREADY_VOIDED`, `TAX_PAYMENT_AMOUNT_INVALID`, `TAX_PAYMENT_ACCOUNT_INVALID`,
`TAX_ADJUSTMENT_ACCOUNT_INVALID`, engine `TRANSACTIONS_DATE_LOCKED`.

## Accounting entries (worked example, USD)

Setup: agencies **State Revenue Dept (example)** (quarterly) and **County Tax Office (example)** (quarterly). Rates
State 6.25% -> State, County 1.50% -> County, combined **Springfield 7.75%** = State + County.

1. Invoice 1,000.00 at Springfield 7.75% (engine, unchanged): Dr A/R 1,077.50 / Cr Sales 1,000.00 / Cr Sales Tax
   Payable 77.50 (`tax_rate_id` = Springfield). Allocation: State 77.50 x 6.25/7.75 = 62.50, County 15.00.
2. Pay the State for Q4: 62.50 from Checking.

| account           | debit | credit |
| ----------------- | ----- | ------ |
| Sales Tax Payable | 62.50 |        |
| Checking          |       | 62.50  |

3. Adjustment, decrease County owed by 1.00 (vendor discount, credit to "Other income"):
   Dr Sales Tax Payable 1.00 / Cr Other income 1.00. An increase (penalty 5.00 to "Penalties" expense):
   Dr Penalties 5.00 / Cr Sales Tax Payable 5.00.
4. Report Q4: State collected 62.50, paid 62.50, owed 0.00; County collected 15.00, adjusted -1.00 + 5.00 = 4.00,
   owed 19.00. Totals owed 19.00 = Sales Tax Payable balance (77.50 - 62.50 - 1.00 + 5.00).
5. Void the payment: Dr Checking 62.50 / Cr Sales Tax Payable 62.50 (note `Voided`, original date). State owed is
   62.50 again; the period stays filed.

## Edge cases

- **Payments for filed periods** are allowed (file first, pay later, or a top-up). **Adjustments for a filed period**
  are rejected (`TAX_PERIOD_FILED`), as is voiding one: unfile the period first, or adjust the next period (QBO
  "prior period error"). Voiding a payment of a filed period is allowed and does not unfile it.
- **Tax return lock.** Once a period is filed, a sales document whose sales tax falls in it (before or after the
  change) is rejected with 400 `SALES_TAX_PERIOD_FILED` (payload `agency_id`, `period_start`, `period_end`, `date`,
  `tax_rate_id`) until the period is unfiled. Guarded (`SalesTaxPeriodLock.subscriber.ts`, engine `*ing` events
  inside the engine transaction): invoice create (delivered only), edit, deliver and delete; payment received create,
  edit and delete. Where the tax was comes from the posted Sales Tax Payable rows (an invoice's accrual rows plus the
  cash rows of payments against it); where it will be comes from the DTO's line rates (a line's `tax_code` is
  resolved to its rate id first, as the engine does) and date. Invoices are checked again after the write
  (`onCreated`/`onEdited`, same transaction) from the saved lines, the stored date and the applied payments' dates,
  so no DTO shape can bypass the lock. A hit counts for an
  agency only in its reporting basis (accrual invoice rows lock accrual agencies, payment cash rows lock cash
  agencies); a combined rate locks its components' agencies. Drafts post nothing and are allowed. Credit notes and
  sales receipts post no rate-tagged tax in the engine, and purchase tax is not in the liability (below), so they are
  not locked. Any change to a locked document is blocked, even one that leaves the tax unchanged (QBO also warns on
  any change to a filed period); the engine has no invoice void, so delete is the only removal path.
- `file_return: true` on a payment files the period (snapshot taken after the payment).
- Overpayment is allowed; owed goes negative (credit with the agency).
- Engine rate edits create a new row: a subscriber copies the agency mapping to the new id. Editing or deleting a rate
  that is a component of a combined rate, or editing a combined rate's percentage via `/tax-rates`, is rejected
  (`COMPONENT_RATE_IN_COMBINED`). Deleting a combined rate keeps its component rows, so
  any history on it still splits. A combined rate's `code` must be unique among tax rates
  (`COMBINED_RATE_COMPONENTS_INVALID` with `reason TAX_CODE_NOT_UNIQUE`).
- Combined-rate components can change only while the combined rate has no GL rows (history would re-split).
  Reassigning a rate to another agency is rejected once it has GL rows (`TAX_RATE_IN_USE`) unless it was unassigned.
- Agency frequency/start date are locked once it has a filing or a live payment/adjustment; the reporting method is
  locked once any period is filed (`TAX_AGENCY_METHOD_LOCKED`), since switching basis recomputes filed periods.
- Concurrency: file, unfile, payment, adjustment, void and agency edit take `SELECT ... FOR UPDATE` on the agency row.
- `POST /payments` and `POST /adjustments` are idempotent (`Idempotency-Key`, A6) and run in the idempotency
  transaction. Payments and voids also need the `Cashflow` Create/Delete permission (they move bank money).
- Base currency only. Financial transactions lock applies to the payment/adjustment date and to its void.
- Cash basis: invoice tax rows carry the engine's basis; payment/adjustment rows have no basis and count in both.

## Test plan

- Jest (pure rules): period math (monthly/quarterly/annual, alignment, before start), combined allocation (sums
  exactly, negative, rounding), GL builder (payment, adjustment +/-, balanced, reversal), liability aggregation.
- Invariants script **C2** section: agencies, rates, combined rate; invoice with the combined rate; report split;
  payment and adjustments post balanced journals; totals owed == Sales Tax Payable balance; filing; adjustment on
  filed period rejected; void reverses; trial balance balances; tax return lock (new, edited and deleted invoice in a
  filed period rejected, draft allowed, filed snapshot still equals live amounts).

## Upstream files touched

- `modules/App/App.module.ts`: register `ObSalesTaxModule`.

## Gaps

- Per-agency liability sub-accounts; tax refunds from an agency; taxable sales detail/summary reports; automatic
  rate lookup by address (P2); web UI.
- Combined-rate splits are rounded on each report range's total, so per-period splits can differ from an all-time
  split by a cent (the agency totals always add up to the tax collected).
- Agency and filing-period endpoints have no delete: an unused agency can be made inactive.
- **Known limitation (review minor 5):** liability report payments/adjustments count by `period_start` within the
  range while collected tax counts by GL date, so `totals.owed + purchase_tax == ledger_balance` holds only over all
  time. A range that does not align with filing periods drops payments for periods that started before `from_date`,
  and there is no opening owed balance; `ledger_balance` is the change over the range, not the amount owed.
- **Known limitation (review minor 8):** engine soft delete of tax rates is off, so editing a rate's name/code/rate
  hard-deletes the old row; history rows on the old id then show `#<id>` with rate 0 in the report. Mappings are
  copied, so amounts stay correct.
- Tax return lock concurrency: the lock check takes `FOR SHARE` on the affected agency rows (filing holds
  `FOR UPDATE` on its agency row) and reads filings with a locking read, so an invoice or payment save waits for a
  filing in progress and then sees it. Unfiled filing history is kept but not yet exposed by an endpoint.
- **Engine gap (closed in P4a):** credit notes and sales receipts posted no sales tax at all, so a refund or credit
  never reduced tax owed. P4a (`design/p4-credits-paid-at-sale.md` D1) posts their tax like invoices, and the tax
  return lock now covers them (create, edit, delete, void, and refunds of credit notes).
- **Migration rename (dev only):** the tenant migration was renamed from `20261215120000_ob_sales_tax.ts` to
  `20261216090000_ob_sales_tax.ts`. A dev tenant DB that already ran the old name fails with knex's "corrupt migration
  directory" error: reset that dev DB (or delete the old row from the tenant's migrations table and drop the `ob_tax_*`
  tables, then migrate). Production never ran the old name.
