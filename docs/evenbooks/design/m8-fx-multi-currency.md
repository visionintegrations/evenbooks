# M8-FX multi-currency: design note (draft, 2026-12-14)

Source decision: `docs/evenbooks/adr/0003-multi-currency-and-upstream-only-features.md` (G25, "build before 1.0", size L,
four PRs). Checked against `origin/main` on 2026-12-14. Repo paths below are relative to `C:/AI/evenbooks`.
When this lands in the repo, it becomes `docs/evenbooks/design/m8-fx-multi-currency.md`.

## 1. What the engine already does

| Area                  | What exists (file)                                                                                                                                                                                                                                                                                                                                                                    | Notes                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Currencies            | `modules/Currencies/*` (`/currencies` CRUD, seeded on setup)                                                                                                                                                                                                                                                                                                                          | Fine as the "currencies in use" list.                                                                                                                                                |
| Rate lookup           | `modules/ExchangeRates/*` (`GET /exchange-rates/latest`, `lib/OpenExchangeRate.ts`)                                                                                                                                                                                                                                                                                                   | Live call only, needs `OPEN_EXCHANGE_RATE_APP_ID`. Nothing is stored.                                                                                                                |
| Rate table            | `database/tenant/migrations/20200419191832_create_exchange_rates_table.ts`                                                                                                                                                                                                                                                                                                            | Table exists but is **unused**, `decimal('exchange_rate')` = knex default DECIMAL(8,2) (too coarse), no unique (currency, date). Do not reuse.                                       |
| Document rate         | `20220128121920_add_exchange_rate_to_transactions.ts`: `exchange_rate DECIMAL(13,9)` on invoices, estimates, receipts, payments, bills, bill payments, credit notes, vendor credits, manual journals, cashflow txns, expenses, refunds; `accounts_transactions.currency_code` + `exchange_rate`; `contacts.opening_balance_exchange_rate`                                             | Rate = home units per 1 foreign unit. Max value 9999.999999999 (see risk R3).                                                                                                        |
| Doc currency          | `SaleInvoices/commands/CommandSaleInvoiceDTOTransformer.service.ts:123` sets `currencyCode: customer.currencyCode`, `exchangeRate: dto.exchangeRate \|\| 1` (same pattern on other docs)                                                                                                                                                                                              | Transaction currency already = contact currency (QBO rule).                                                                                                                          |
| GL conversion         | `Bills/commands/BillsGL.ts:97`, `Expenses/subscribers/ExpenseGL.ts:75`, `*models*.localAmount = amount * exchangeRate`                                                                                                                                                                                                                                                                | Ledger `debit/credit` are **home** amounts, computed as JS float products and rounded by MySQL to DECIMAL(13,3). Entry keeps `currency_code` + `exchange_rate`.                      |
| Foreign balance       | `Ledger/Ledger.ts:183-188` divides home by rate to get a foreign closing balance                                                                                                                                                                                                                                                                                                      | Float division; per-account foreign balances are approximations.                                                                                                                     |
| Per-currency A/R, A/P | `Accounts/repositories/Account.repository.ts:128` `findOrCreateAccountReceivable(currencyCode)`, `findOrCreateAccountsPayable(currencyCode)`; names fixed by `20261020120000_fix_currency_account_names.ts`                                                                                                                                                                           | Matches QBO (one A/R and one A/P per currency, auto-created).                                                                                                                        |
| Foreign accounts      | `Accounts/CommandAccountValidators.service.ts:151` (`ACCOUNT_TYPE_NOT_SUPPORTS_MULTI_CURRENCY`); `constants/accounts.ts` `multiCurrency: true` on cash, bank, credit card                                                                                                                                                                                                             | Matches QBO (bank/card/AR/AP carry a currency; income/expense do not).                                                                                                               |
| Contact currency lock | `currencyCode` only in `Customers/dtos/CreateCustomer.dto.ts:30` / `Vendors/dtos/CreateVendor.dto.ts:59`, not in edit DTOs                                                                                                                                                                                                                                                            | Already fixed after create (stricter than QBO's "after first txn"; acceptable).                                                                                                      |
| Payment account check | `BillPayments/commands/BillPaymentValidators.service.ts:247` `WITHDRAWAL_ACCOUNT_CURRENCY_INVALID`                                                                                                                                                                                                                                                                                    | Payment account must be home or contact currency. Check the receive side has the same.                                                                                               |
| Realized gain/loss    | `PaymentReceived/commands/PaymentReceivedAccrualGL.ts:57-140`, `BillPayments/commands/BillPaymentAccrualGL.ts:89-126`; account slug `exchange-grain-loss` (sic) seeded in `database/tenant/seeds/data/accounts.ts:316`                                                                                                                                                                | gain = Σ paymentAmount × (paymentRate − invoiceRate), posted against A/R(ccy) and Exchange Gain or Loss. **Accrual only.**                                                           |
| Cash basis            | `PaymentReceived/commands/PaymentReceivedCashGL.ts:101,153,180,230`, `BillPayments/commands/BillPaymentCashGL.ts:172,272`                                                                                                                                                                                                                                                             | Deposit at payment rate, income/tax at invoice rate, no gain/loss leg; slice 1 adds it so the cash view balances when the rates differ (R1, R4). Line 230 adjustment gets converted. |
| Base-currency lock    | `Organization/Organization/OrganizationBaseCurrencyLocking.service.ts` + `@LockMutateBaseCurrency` decorator                                                                                                                                                                                                                                                                          | Coverage depends on which models are decorated: to be verified by test.                                                                                                              |
| Reports               | Ledger-based reports read home `debit/credit`; aging uses `dueAmountLocal` (`FinancialStatements/modules/AgingSummary/AgingSummary.ts:56`, spec covers rates)                                                                                                                                                                                                                         | Home currency already. No realized/unrealized gain/loss reports.                                                                                                                     |
| Exact money helpers   | `ob/Reports/money.ts` (`toMilli`, `milliTimesRate`, BigInt, half away from zero); `ob/BillApprovals/BillApprovals.rules.ts:127` `baseMilli`; `ob/Vendor1099` `baseCents`                                                                                                                                                                                                              | Reuse; promote to `ob/common/fx-money.ts`.                                                                                                                                           |
| Evenbooks modules     | Hard-code `exchangeRate: 1`: `ob/BankDeposits/BankDeposits.utils.ts:162`, `ob/BankFeed/posting.utils.ts:63`, `ob/CreditCardCredits/*.utils.ts:121`, `ob/CustomerDeposits/*.utils.ts:153`, `ob/Payments/PaymentFee.service.ts:194`, `PaymentSettlement.service.ts:564`, `RefundSettlement.service.ts:388`, `ob/SalesTax/SalesTax.utils.ts:369`, `ob/Transfers/Transfers.service.ts:46` | Silently wrong for foreign accounts/contacts. Must convert or reject.                                                                                                                |
| QBO import            | `ob/Migration/qbo/QboPlanner.ts:321` rejects non-home currency                                                                                                                                                                                                                                                                                                                        | Out of M8-FX scope (follow-up).                                                                                                                                                      |
| Settings              | No multi-currency switch (`Features/FeaturesConfigure.ts`, `constants/metable-options.ts`)                                                                                                                                                                                                                                                                                            | Gap.                                                                                                                                                                                 |
| Web                   | Money is integer cents (`src/lib/money.ts`); no `exchangeRate` sent anywhere; customer form defaults to `q.baseCurrency()` and shows currency; `data/engine/vendors.ts:89` sends currency; `features/bill-approvals/save.ts:20` already knows the engine compares in home                                                                                                             | All forms are home-currency only today.                                                                                                                                              |
| Invariants            | `scripts/evenbooks/accounting_invariants.py` (7.1k lines, sections `# --- XX ---`, `near()` tolerance 0.005, trial-balance check after each section)                                                                                                                                                                                                                                  | No FX section.                                                                                                                                                                       |

### Gaps against QuickBooks Online multi-currency (described in our words)

1. **Switch.** QBO has a one-way company setting; once on, the home currency is frozen. We have neither the switch nor a proven freeze.
2. **Rates.** QBO keeps a dated rate per currency, pre-fills it on every form and lets the user overwrite it per transaction. We have no stored rates.
3. **Contact/account currency.** Exists in the engine; web only partially (customers yes, vendors send it, accounts no).
4. **Forms.** QBO shows the contact's currency, a "1 FOREIGN = x HOME" rate field and totals in both currencies. Web: nothing.
5. **Realized gain/loss.** Exists (accrual). Needs exact-to-zero settlement, cash basis, a report.
6. **Unrealized gain/loss.** QBO lets you revalue open foreign balances at a date and shows an unrealized gain/loss report. We have nothing. **Decision: in scope** (ADR item 2; the BUILD_PROMPT invariant "multi-currency revaluation round-trips" needs it). Revaluation posts an auto-reversing journal; it is optional for the user.
7. **Reports.** Statements in home currency (done); lists/aging show the foreign amount plus home equivalent (web gap); A/R, A/P aging per currency subtotal.

## 2. Accounting rules (test first, then invariant)

Conventions: rate is a decimal string, at most 9 dp, `> 0`, home per foreign. Every home amount is
`round_half_away(foreign_amount × rate, 2 dp)` computed in exact decimal (BigInt), never a JS float product.

| #   | Rule                                                                                                                                                                                                                                                                                                                                          | Slice | Test to write first                                                                                                                                                 | Invariant check (new section `# --- FX ---`)                                                                                                                                     |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Every posted transaction balances in home currency (Σdebit = Σcredit, exact to 0.001).                                                                                                                                                                                                                                                        | 1     | `ob/Fx/LedgerBalanceGuard.spec.ts`: a foreign invoice with 3 lines at rate 1.234567891 produces balanced entries; a forced 0.02 gap throws `LEDGER_UNBALANCED`.     | After each FX scenario, query `accounts_transactions` per (reference_type, reference_id) via the existing GL/journal report and assert Σdebit = Σcredit; trial balance balances. |
| R2  | Rounding: each line's home amount is rounded to cents; the control line (A/R, A/P, bank) = round(doc total × rate). Any residual (≤ 0.005 × lines) is added to the largest income/expense line, never to the control account.                                                                                                                 | 1     | `Fx.rounding.spec.ts`: 3 lines of 33.33 EUR at 1.10001 -> A/R = round(99.99 × 1.10001), lines sum exactly to it.                                                    | Invoice home A/R = round(total × rate) exactly.                                                                                                                                  |
| R3  | Fully settled foreign doc leaves **zero foreign and zero home** on its A/R / A/P: the final payment's gain/loss = remaining home balance of the doc − home value of the payment (not Σ amount × Δrate).                                                                                                                                       | 1     | `PaymentFxSettlement.spec.ts`: invoice 100 EUR @1.10, pay 40 @1.12 then 60 @1.07 -> A/R(EUR) home = 0.00, gain/loss = 40×0.02 + 60×(−0.03) exactly. Same for bills. | Pay a foreign invoice and bill in two parts at different rates; customer/vendor home balance = 0, A/R(EUR) and A/P(EUR) home balance = 0, Exchange Gain or Loss = expected.      |
| R4  | Cash basis: a payment at a rate different from the invoice rate posts the gain/loss leg in the cash ledger too, so the cash-basis trial balance balances.                                                                                                                                                                                     | 1     | `PaymentReceivedCashGL.fx.spec.ts` (and bill side).                                                                                                                 | Trial balance with `basis=cash` balances after the R3 scenario.                                                                                                                  |
| R5  | Rate defaulting: a doc without a rate takes the latest stored rate on or before the doc date; none stored -> `EXCHANGE_RATE_REQUIRED` (never silently 1) for foreign docs. Home-currency docs always rate 1.                                                                                                                                  | 1     | `ExchangeRateResolver.spec.ts`.                                                                                                                                     | Create a foreign invoice with no rate; stored rate is applied.                                                                                                                   |
| R6  | Switch: multi-currency can be turned on, never off once any foreign contact/account exists; home currency cannot change once any ledger entry exists or the switch is on. Foreign contacts/accounts rejected while off (`MULTI_CURRENCY_DISABLED`).                                                                                           | 1     | `MultiCurrencySetting.spec.ts`; `BaseCurrencyLock.spec.ts` over every posting model.                                                                                | `PUT /organization` with a new base currency fails after posting; turning off fails.                                                                                             |
| R7  | Evenbooks flows that cannot convert yet reject foreign currency with `FOREIGN_CURRENCY_NOT_SUPPORTED` instead of posting rate 1.                                                                                                                                                                                                              | 1     | One spec per listed `ob/*` module.                                                                                                                                  | Customer deposit / online payment for a EUR customer -> 400.                                                                                                                     |
| R8  | Revaluation at date D: for each open foreign doc and foreign bank/card account, adj = round(foreign open × rate_D) − current home balance; post one journal (type `ObFxRevaluation`) Dr/Cr control accounts vs Exchange Gain or Loss, and its exact reverse dated D+1. Re-running for the same D voids the previous run first. Never deleted. | 1     | `FxRevaluation.spec.ts`: two invoices, one bill, one EUR bank; after reval, each home balance = foreign × rate_D; on D+1 balances are back to pre-reval values.     | Reval round-trip: home balances = foreign × rate_D on D; equal to pre-reval values on D+1; reversal nets to 0.                                                                   |
| R9  | Transfers/deposits/journals between a foreign and a home account: the home side is the user's entered home amount (rate derived) or foreign × rate; entry balances in home.                                                                                                                                                                   | 3     | `Transfers.fx.spec.ts`, manual-journal spec with mixed currencies (all lines one foreign currency + home lines).                                                    | Transfer 1,000 EUR -> USD bank; both home balances move by the same home amount.                                                                                                 |
| R10 | Sales tax on a foreign invoice is a home-currency liability = round(tax foreign × doc rate).                                                                                                                                                                                                                                                  | 3     | `SalesTax.fx.spec.ts`.                                                                                                                                              | Sales tax liability report includes the converted tax.                                                                                                                           |

## 3. Slice plan (4 PRs)

### Slice 1 (engine): rates, switch, settlement correctness, revaluation, reports

- **Scope:** new module `packages/server/src/modules/ob/Fx/` with: `ObExchangeRate` model + `/api/ob/fx/rates` (list, create, edit, delete-if-unused; optional "fetch latest" that calls the existing `ExchangeRates` service only when the key is set); `ExchangeRateResolver` (R5) wired by a `*.onCreating/onEditing` subscriber per foreign-capable doc; `/api/ob/fx/settings` (GET, `POST enable`) storing `ob.multi_currency_enabled` in the settings table; base-currency lock coverage (R6); guards (R7) in the listed `ob/*` modules; `LedgerBalanceGuard` + rounding (R1/R2); settlement fix (R3) and cash-basis leg (R4); revaluation (R8: `POST /api/ob/fx/revaluations`, `GET`, `POST :id/void`); reports `GET /api/ob/fx/reports/realized-gain-loss` and `/unrealized-gain-loss` (from `accounts_transactions` where account = Exchange Gain or Loss, split by transaction type; unrealized also lists the per-doc computation at an as-of date without posting). Shared exact-decimal helper `ob/common/fx-money.ts` (from `ob/Reports/money.ts`).
- **Upstream files that must change (each -> UPSTREAM_DIFF.md line):** `Ledger/LedgerStorage.service.ts` (call the balance guard + rounding before write); `PaymentReceived/commands/PaymentReceivedAccrualGL.ts` and `BillPayments/commands/BillPaymentAccrualGL.ts` (R3 final-payment residual); `PaymentReceived/commands/PaymentReceivedCashGL.ts`, `BillPayments/commands/BillPaymentCashGL.ts` (R4, and convert the adjustment at line 230); `Bills/commands/BillsGL.ts`, `SaleInvoices/ledger/InvoiceGLEntries.ts` (or their entry builders) only if R2 cannot be done centrally in the guard; possibly `@LockMutateBaseCurrency` on models missing it. Keep each edit a one-line call into `ob/Fx`.
- **Migrations:** `20261230120000_ob_exchange_rates.ts` (`ob_exchange_rates`: id, currency_code CHAR(3), date, rate DECIMAL(19,9), source enum manual/feed, user_id, timestamps, unique(currency_code, date)); `20261230120100_ob_fx_revaluations.ts` (id, date, journal ids, voided_at, user_id, rates JSON snapshot); `20261230120200_widen_exchange_rate_columns.ts` (all `exchange_rate` columns from the 2022 migration to DECIMAL(19,9), R3 risk).
- **Acceptance criteria:**
  - Multi-currency is off for new companies; foreign contacts/accounts are rejected while off; enabling works once and cannot be undone once a foreign contact or account exists.
  - Home currency cannot be changed after the first posted entry (test over every posting doc type).
  - Rates: create/edit/list; a foreign invoice without a rate gets the latest rate on or before its date; none -> `EXCHANGE_RATE_REQUIRED`.
  - Invoice 100 EUR @1.10, payments 40 @1.12 + 60 @1.07: A/R(EUR) home 0.00, realized gain/loss −1.00 exactly; same on bills; cash-basis TB balances.
  - Revaluation at month end: each open foreign balance home = foreign × rate; auto-reversal next day; void works; unrealized report matches the journal.
  - Every listed `ob/*` flow either converts or returns `FOREIGN_CURRENCY_NOT_SUPPORTED`.
  - Targeted jest (`--maxWorkers=2`), server e2e on the live stack, invariant script with new `# --- FX ---` section green.
- **e2e:** server API e2e only (no web yet): the acceptance flow above through HTTP, plus the invariant section.

### Slice 1b (engine): revaluation, gain/loss reports, R14-R17

Built on 1a (rates, switch, exact settlement). New code in `ob/Fx/`; upstream untouched except where noted.

**Revaluation (R8).** Table `ob_fx_revaluations` (migration `20261230120100_ob_fx_revaluations.ts`): `id`, `date`,
`reversal_date` (D+1), `journal_type` (`ObFxRevaluation`), `reversal_type` (`ObFxRevaluationReversal`), `gain_loss`
DECIMAL(19,3), `rates` (JSON `{ccy: "rate"}`), `lines` (JSON snapshot of the items), `user_id`, `voided_at`,
`voided_by`, timestamps. The ledger rows of a run are `(journal_type, id)` dated D and `(reversal_type, id)` dated D+1.

- `POST /api/ob/fx/revaluations` `{ date, rates?: { EUR: "1.25" } }`. A currency without an entered rate takes the
  stored rate on or before D (R5, `EXCHANGE_RATE_REQUIRED` when none). Response = the run (below). Nothing to revalue:
  `FX_REVALUATION_NOTHING_TO_POST` (400).
- `GET /api/ob/fx/revaluations?includeVoided` (newest first), `GET /api/ob/fx/revaluations/:id`
  (`{ id, date, reversalDate, status: posted|voided, gainLoss, rates, lines[], voidedAt }`). On the wire
  `rates` is a list `[{ currencyCode, rate }]` sorted by code (the stored JSON stays a map): the global serializer
  snake-cases object keys, so a `{ EUR: … }` map would reach the client as `e_u_r`.
- `POST /api/ob/fx/revaluations/:id/void`: reverses the still-open rows of both journals on their own dates
  (`LedgerReversalService`, A1 checks), sets `voided_at`. Never deleted. Already voided: `FX_REVALUATION_ALREADY_VOIDED`.
- Re-run for a date with a posted run: the earlier run is voided first, in the same transaction.
- Closing date (A1): both D and D+1 go through the transactions-locking guard (group Financial) before anything is written.

Items (as of D, only the document's own postings; earlier revaluations have reversed by D):

| Item                               | Foreign open at D                                                                                                              | Booked home (debit-positive)                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Invoice (delivered, dated ≤ D)     | total − payments dated ≤ D − credit-note applications (credit dated ≤ D) − write-off (≤ D)                                     | round(total × r) − Σ round(paid × r) − Σ round(applied × r_credit) − round(written off × r)   |
| Bill (open, dated ≤ D)             | total − payments ≤ D − vendor-credit applications (credit dated ≤ D)                                                           | −(same on the credit side)                                                                    |
| Credit note / vendor credit (open) | total − applications (to docs dated ≤ D) − refunds ≤ D                                                                         | −round(total × r) + Σ round(applied × r) + Σ round(refund × r) (vendor credit: opposite sign) |
| Foreign bank, cash, credit card    | Σ exact foreign per row ≤ D (revaluation rows excluded): the source document's amount, else home ÷ rate at rate ≥ 1; see below | Σ (debit − credit) over the same rows, summed in thousandths                                  |

Invoice and bill reliefs follow R3 as posted: each payment takes round(amount × r) except the last one (by date, then
id), which takes the remaining home balance when the document is settled (credits and write-off counted whatever
their date, as the re-posted payment did). Only payments, credits and write-offs dated ≤ D count toward the balance
at D. A settled document (foreign open = 0) is never listed.

Foreign bank/card accounts: the ledger stores only home amounts. A row's foreign amount is the source document's
amount (payment received, bill payment, bank transaction, expense: one row on the account) when round(amount × rate)
reproduces the stored home amount; else home ÷ rate, only at a rate ≥ 1 and only when it converts back. A row in
another currency, a rate < 1 without a matching source amount, or a booked balance with fractions of a cent: the
account is **not revalued** (nothing posted for it) and is returned in `notRevalued[]` (run result and unrealized
report) with the reason. Never a guessed adjustment.

At most one posted run per date: `posted_date` (= date while posted, NULL once voided) has a unique index (migration
`20261230120300_ob_fx_revaluation_posted_date.ts`); the loser of a concurrent run gets `FX_REVALUATION_ALREADY_POSTED`
(409). Entered rate keys are upper-cased; a key that is not 3 letters (`FX_REVALUATION_INVALID_CURRENCY_CODE`) or a
currency with nothing open (`FX_REVALUATION_RATE_UNUSED`) is refused. Realized report: `fromDate > toDate` is refused
(`FX_REVALUATION_INVALID_DATE_RANGE`); manual journals on Exchange Gain or Loss are their own type `ManualJournal`.

**Refunds (R7, 1b).** Upstream posts a credit note / vendor credit refund unconverted, so refunds of a foreign credit
are refused (`FOREIGN_CURRENCY_NOT_SUPPORTED`). Converting them is a follow-up.

Only open documents (foreign open ≠ 0) whose contact currency is not home, and foreign accounts with a non-zero foreign
or home balance. `target = sign × round(foreign open × rate_D)`, `adj = target − booked` (debit-positive). Items with
adj = 0 are listed but post nothing.

Journal at D (all lines home currency, rate 1, exact cents, balanced; ledger type `ObFxRevaluation`):

- per item with adj ≠ 0: the control account (A/R or A/P of the document's currency, or the bank/card account), the
  document's contact, Dr adj when adj > 0 else Cr |adj|;
- Exchange Gain or Loss: one line per basis group, Cr Σadj when Σadj > 0 (gain) else Dr. Document lines are
  `accrual` basis (A/R and A/P are not in the cash view), bank lines `general`, so each view balances on its own.
- Reversal at D+1 (`ObFxRevaluationReversal`): the same lines with debit and credit swapped.

Worked example (EUR, rate_D 1.25): invoice 200 @1.10 paid 50 @1.15 (open 150, booked 165.00, target 187.50,
adj +22.50); bill 80 @1.10 (booked −88.00, target −100.00, adj −12.00); EUR bank 50 at 57.50 (target 62.50, adj +5.00).
D: Dr A/R(EUR) 22.50, Cr A/P(EUR) 12.00, Dr bank 5.00, Cr Exchange Gain or Loss 10.50 (accrual) and 5.00 (general).
D+1: the exact reverse. Gain = Σadj = 15.50.

**Reports.**

- `GET /api/ob/fx/reports/realized-gain-loss?fromDate&toDate`: rows of `accounts_transactions` on Exchange Gain or Loss
  in the range, accrual view (general + accrual rows), `ObFxRevaluation*` excluded. Response
  `{ fromDate, toDate, currencyCode, total, byType: [{ transactionType, gainLoss }], transactions: [{ date,
transactionType, transactionId, transactionNumber, gainLoss }] }`; gain is positive (credit − debit), exact decimals.
- `GET /api/ob/fx/reports/unrealized-gain-loss?asOfDate&rates[EUR]=…`: the item computation above without posting:
  `{ asOfDate, currencyCode, rates: [{ currencyCode, rate }], items: [{ kind, id, number, contactId, accountId, currencyCode, foreignOpen,
bookedHome, rate, revaluedHome, gainLoss }], total, posted: { id, gainLoss } | null }`. `posted` is the run posted
  for that date (if any): its `gainLoss` equals `total` when nothing changed since.

**R14.** `FxSiblingPaymentsSubscriber` also listens to credit note apply/unapply (`creditNote.onApplyToInvoicesCreated`,
`onApplyToInvoicesDeleted`) and vendor credit apply/unapply (`vendorCredit.onApplyToInvoicesCreated`, `…Deleted`) and
re-posts every payment on the affected documents (suppressErrors false).

**R15.** `ProgressInvoicingService` resolves the invoice rate with `ExchangeRateResolver` at the invoice date (an
`exchangeRate` in the request wins); a home-currency estimate stays at 1.

**R16.** Guard: billing time onto an invoice for a foreign-currency customer is refused with
`TIME_FOREIGN_CURRENCY_UNSUPPORTED` (time carries home-currency rates). Converting time at the invoice rate is a
follow-up.

**R17 seam.** `ob/Fx/fx-closed-period-policy.ts` holds `CLOSED_PERIOD_REPOST_POLICY` (default `'refuse'`) and
`enforceClosedPeriodRepostPolicy()`, the only place the sibling re-post decides what happens when a changed posting
falls in a closed period. `'refuse'` = today's behaviour (transactions-locking guard, `TRANSACTIONS_DATE_LOCKED` unless
overridden). `'adjust-in-open-period'` is declared but not built: selecting it throws until the residual adjustment is
written. Switching = changing that one constant (plus building the alternative).

**Tests first.** `FxRevaluation.spec.ts` (item maths for invoices, bills, credits, bank; journal lines balance;
reversal = exact swap; worked example), `FxRevaluation.service.spec.ts` (re-run voids first, closing date on D and D+1,
void), `FxReports.spec.ts` (realized split by type, revaluation excluded; unrealized equals the run), R14 listener
spec, `ProgressInvoicing.service.spec.ts` (rate resolved at invoice date), time guard spec, `fx-closed-period-policy.spec.ts`.
Invariants (FX section): revaluation round trip (home = foreign × rate_D on D, back on D+1, reversal nets to 0,
re-run, void), unrealized report = journal, realized report = Exchange Gain or Loss activity, R14 credit apply settles
A/R to zero.

### Slice 2 (web): settings, currencies, rates, contacts, accounts

- **Scope:** Settings -> Advanced -> Currency: home currency (read-only), "Multi-currency" toggle with a one-way confirm, Currencies list (add/remove), Exchange rates screen (per currency, dated, add/edit, "get latest" only when the engine says a feed is configured). Customer and vendor forms: currency picker shown only when multi-currency is on, locked after save (engine rule). Chart of accounts: currency on bank, cash, credit card (and the auto-created A/R, A/P shown read-only). Lists show a currency column when on.
- **Files:** `packages/web/src/features/settings/` (new `CurrencySettingsSection.tsx`, `settings-model.ts`), new `features/currencies/` (rates screen), `data/engine/fx.ts` + `data/source.ts` + `data/queries.ts`, `features/customers/CustomerFormSheet.tsx`, `features/vendors/*`, `features/accounts/*`. No upstream files.
- **Migrations:** none.
- **Acceptance criteria:** toggle hidden state matches engine; turning on asks to confirm and cannot be undone in UI; rates screen validates `> 0`, ≤ 9 dp, sends decimal strings; customer/vendor/account currency appears only when on and is read-only after save; vitest for models; no QBO trade dress.
- **e2e:** `packages/web/e2e/multi-currency.spec.ts` part 1: enable, add EUR + rate, create EUR customer, EUR vendor, EUR bank account.

#### Slice 2 web: implementation notes (2026-12-14)

- **Screens and routes.** Settings → Advanced → Currency (`/settings?tab=advanced`): home currency read-only,
  Multi-currency On/Off. Turning it on asks to confirm and is one way in the UI. The engine's
  `POST /api/ob/fx/settings/disable` (allowed while no foreign contact or account exists) has no button in the web app.
  New page `/currencies` (Gear → Lists → Currencies, shown only when multi-currency is on, and linked from the
  settings section): the company's currencies with the latest rate and its date, Add currency, Remove, and per
  currency the dated rate history (`/currencies?code=EUR`) with Add rate, Edit and Delete.
- **Endpoints** (adapter `data/engine/fx.ts`, snake_case on the wire): `GET /api/ob/fx/settings`
  (`enabled`, `base_currency`, `in_use`; a 404 means the engine has no FX module and the section says so),
  `POST /api/ob/fx/settings/enable`; `GET|POST /api/currencies`, `DELETE /api/currencies/{code}`;
  `GET|POST /api/ob/fx/rates`, `PUT|DELETE /api/ob/fx/rates/{id}`. Contacts send `currency_code` on create
  (`/api/customers`, `/api/vendors`); accounts send `currency_code` on create (`/api/accounts`).
- **Rates** stay decimal strings end to end: the form accepts digits with at most 9 decimals and `> 0`, trims
  zeros, and sends the string; nothing multiplies money in this slice. Display is "1 EUR = 1.1 USD".
- **Contact and account currency.** Shown only when multi-currency is on; a picker of the company's currencies
  (home first). Read-only after save: the engine's edit DTOs have no `currency_code`, so the lock is at save, not
  at first transaction (R9). Accounts: only cash, bank and credit card types take a currency (engine
  `multiCurrency` flag); other types always use home. The chart of accounts and vendor list show a Currency
  column when on (the customer list already has one).
- **Errors** mapped in our own words: `MULTI_CURRENCY_DISABLED`, `MULTI_CURRENCY_IN_USE`,
  `INVALID_EXCHANGE_RATE`, `EXCHANGE_RATE_EXISTS`, `EXCHANGE_RATE_IN_USE`, `EXCHANGE_RATE_HOME_CURRENCY`,
  `CURRENCY_CODE_EXISTS`, `CANNOT_DELETE_BASE_CURRENCY`, `ACCOUNT_TYPE_NOT_SUPPORTS_MULTI_CURRENCY`,
  `ACCOUNT_CURRENCY_NOT_SAME_PARENT_ACCOUNT`.
- **Edge cases.** New companies get eight seeded currencies (EUR, GBP, CAD and others), so EUR is usually there
  already. Remove is hidden for the home currency and for any currency a contact or account uses (the engine's
  delete does not check use). "Get latest rate" is left out: the engine does not say whether a rate feed is
  configured. Sample data keeps everything in memory, starting with multi-currency off.

### Slice 3 (web + small engine): transaction forms and payments

- **Scope:** every sales, purchase, payment, deposit, transfer, expense/check, credit and journal form: when the contact/account is foreign, show the currency, a "1 EUR = [rate] USD" field pre-filled from the resolver (`GET /api/ob/fx/rates/resolve?currency&date`, re-fetched when the date changes unless the user edited it), line amounts in foreign, totals in foreign and home. Receive payment / Pay bills: only that contact's currency docs; deposit/payment account limited to home or contact currency; show realized gain/loss preview. Engine: convert (R9, R10) in `ob/Transfers`, `ob/BankDeposits`, `ob/SalesTax` and the `ob/receive-payment` / `ob/pay-bills` endpoints; leave customer deposits, online payments, bank feed, credit card credits rejected (R7) unless trivial.
- **Files:** `features/invoices`, `estimates`, `sales-forms`, `payments`, `bills`, `bill-payments`, `expenses`, `vendor-credits`, `money`, `deposits`, `journal`, `purchase-orders`, `recurring`; shared `components/ForeignCurrencyFields.tsx` + `lib/fx.ts` (exact decimal × cents). Server: `ob/Transfers`, `ob/BankDeposits`, `ob/SalesTax`, `ob/Payments` (new code only).
- **Acceptance criteria:** home-currency forms unchanged (snapshot/vitest); foreign forms send `exchangeRate` as a string with ≤ 9 dp; home totals in the UI equal the engine's `*_local` values to the cent; payment against invoices at another rate posts the expected gain/loss; transfer EUR->USD balances; invariant FX section extended (R9, R10).
- **e2e:** `multi-currency.spec.ts` part 2: EUR invoice, partial payment at a different rate, EUR bill + payment, EUR->USD transfer, foreign journal entry.

#### Slice 3 web: implementation notes (2026-12-15)

- **Screens.** Invoice, estimate, sales receipt and credit memo (`SalesFormPage`), bill, vendor credit, Receive
  payment and Pay bills. When multi-currency is on and the customer's or vendor's currency is not home, the form shows
  a currency box under the header: the document currency, an exchange-rate field "1 EUR = [rate] USD", the total in
  the foreign currency and its home equivalent. Shared pieces: `components/ForeignCurrencyFields.tsx` (field +
  `useDocumentFx` hook) and `lib/fx.ts` (`homeCents`: BigInt foreign cents × decimal rate, half away from zero).
- **Rate default.** There is no resolve endpoint on main (`/api/ob/fx/rates/resolve` was planned, not built): the
  form takes the latest stored rate on or before the document date from `GET /api/ob/fx/rates` (the same R5 rule the
  engine applies) and re-defaults when the date or contact changes until the user types a rate (Save and new
  and Clear forget a typed rate). Edit mode loads the
  document's stored `exchange_rate` and keeps it. Stored rates arrive as DECIMAL(19,9) text ("1.100000000") and are
  shown trimmed as text (`canonicalRate`: "1.1", "2"). No stored rate: the field is empty and Save asks for one.
- **Get latest rate.** `GET /api/ob/fx/settings` now returns `feed_configured`; when true the field (and the
  currency's rate list on `/currencies`) offer "Get latest rate" (`GET /api/exchange-rates/latest?from_currency=EUR&to_currency=USD`,
  a JSON number turned into a decimal string with at most 9 decimals). It fills the field; it stores nothing.
- **Payload.** Foreign documents add `exchange_rate` as a decimal string to `POST|PUT /api/sale-invoices`,
  `/api/ob/sale-invoices`, `/api/sale-estimates`, `/api/sale-receipts`, `/api/credit-notes`, `/api/bills`,
  `/api/ob/bills`, `/api/vendor-credits` (the engine's FX request check validates and converts it). Received
  payments (`/api/payments-received`, the `payment` of `ob/receive-payment`) and each `ob/pay-bills` payment get
  `exchange_rate` as a JSON number (`ob/*` payment routes skip the FX request check and the bill-payment DTO is
  `@IsNumber` without conversion). The currency is never
  sent: the engine takes it from the contact. Home-currency documents and companies with multi-currency off send
  exactly what they sent before (no new keys; vitest pins it, including a page-level test with multi-currency on).
  Typed rates are capped at 10 digits before the point and 15 significant digits, so `Number(rate)` is exact.
- **Payments.** A payment is in its contact's currency, so Receive payment lists only that customer's invoices, which
  share its currency. Pay bills lists foreign bills only when the payment account is home or in that currency, asks
  one rate per foreign currency among the picked bills, and sends it on each of those vendors' payments. A bill's
  currency is the bill's own `currency_code`, else its vendor's from the full vendor list (inactive vendors too);
  while it is unknown the bill can't be paid (never assumed home, which would post at rate 1). Totals and toasts
  show one amount per currency, each in its own currency; Receive payment shows the customer's currency. No
  realized gain/loss preview: the web does not compute accounting. A tolerant adapter (`realizedGainLossFrom` in
  `lib/fx.ts`) reads `realized_gain_loss` `{ amount: "-1.00", currency_code }` from a saved payment when the engine
  sends it (planned in the slice 3 engine PR) and adds it to the toast; absent, nothing shows.
- **Fixes folded in.** `DELETE /api/currencies/{code}` errors `CURRENCY_IN_USE` (payload `usedBy`) and
  `CANNOT_DELETE_BASE_CURRENCY` get plain messages on `/currencies`. A customer or vendor without a currency code
  falls back to the company's home currency, not USD.
- **Engine gaps (Team Sales).** (1) `ob/receive-payment` and `ob/pay-bills` skip the FX request check: a foreign
  payment without a rate posts at 1 instead of resolving or failing (`EXCHANGE_RATE_REQUIRED`); the web always sends
  one. (2) Expenses / checks: `/api/expenses` is not a document route (no R5 default, no check that `currency_code`
  matches the payment account) and `ob/expenses` refuses foreign currency, so the expense form stays home-only.
  (3) Refund receipts (`ob/refund-receipts`) are not under the FX check: the form stays home-only and refuses
  to save one for a foreign customer ("Refund receipts are home-currency only for now"). (4) Transfers,
  bank deposits, sales tax and journal entries still refuse foreign accounts (R7, R9, R10 not built). (5) No
  resolve endpoint, no `realized_gain_loss` on payment responses yet, no `currency_code` on the due-document lists.
  Error codes mapped in advance: `EXCHANGE_RATE_REQUIRED`, `FOREIGN_CURRENCY_NOT_SUPPORTED`, `CURRENCY_MISMATCH`,
  `WITHDRAWAL_ACCOUNT_CURRENCY_INVALID`, `TIME_FOREIGN_CURRENCY_UNSUPPORTED`, `CURRENCY_IN_USE`.

### Slice 4 (web): lists, registers, aging, reports, revaluation, full e2e

- **Scope:** Sales / Expenses transaction lists, customer/vendor pages, account registers: foreign amount + home equivalent columns (registers of foreign bank accounts show foreign and home running balance). A/R and A/P aging: home totals with a foreign-balance column per contact (data already local in `AgingSummary.ts`). Reports: Realized gain/loss, Unrealized gain/loss (with "Revalue now" action and revaluation history with Void). Release-notes entry.
- **Files:** `features/transactions`, `register`, `customers`, `vendors`, `reports` (+ `data/engine/reports.ts`), new `features/fx-revaluation/`. Engine: only if list endpoints lack `currency_code`/`*_local` (add in `ob/` read models, not upstream).
- **Acceptance criteria:** ADR acceptance flow passes end to end on the live stack for sales and purchase sides; reports reconcile to the Exchange Gain or Loss account on P&L; aging totals equal A/R(all currencies) on the balance sheet.
- **e2e:** `multi-currency.spec.ts` part 3 = full ADR flow (enable -> rate -> customer -> invoice -> partial payment at another rate -> realized report + P&L -> month-end revaluation -> unrealized report + reversing journal -> purchase side), then the invariant script.

#### Slice 4 web: implementation notes (2026-12-15)

- **Lists.** Sales and Expenses transactions and the customer and vendor pages: when multi-currency is on and a row's
  currency (the document's `currency_code`, else its contact's) is not home, the row gets `fx` (`features/transactions/txn-fx.ts`):
  a "Foreign amount" column ("€1,000.00") and the Amount/Total column in home currency, headed "Amount (USD)".
  Expenses and purchase orders never take the contact's currency (a home bank pays a foreign vendor in home
  currency): their own currency, else home. Home = amount × the document's stored `exchange_rate` with `homeCents`
  (the engine's own rounding, so it equals `total_local`). Off, or no foreign row: the same rows and columns as before.
- **Money bars** (Sales, Customers, Vendors) are in home currency: each foreign document or payment at its stored
  rate. A foreign customer's balance has no rate, so its open and overdue parts come from its delivered invoices.
  A foreign amount with no stored rate is left out and the segment says "N not converted".
  Mapped from: `/api/sale-invoices`, `/api/payments-received`, `/api/sale-receipts`, `/api/credit-notes`,
  `/api/bills`, `/api/bill-payments` (all send `currency_code` and `exchange_rate`).
- **Contact balances.** `/api/customers` and `/api/vendors` send a foreign contact's `balance` in its own currency:
  the lists and the contact page now format it in that currency (it was shown with the home symbol).
- **Registers.** `/api/ob/reports/transactions` is home only (no currency, rate or foreign amount per line): the
  register of a foreign bank, cash or card account says its amounts are in home currency. No foreign running balance.
- **Aging summaries.** The engine's A/R and A/P aging summary is home only and its rows carry no contact id. When
  multi-currency is on, the web adds a "Foreign balance" column: per contact (matched by display name), the sum of
  the foreign `due_amount` of its delivered invoices (open bills) dated on or before the as-of date, the same rows
  the engine ages. It reads every page of `/api/sale-invoices` (`/api/bills`), up to 50,000 documents (past that
  the column is left off with a notice). A name used by more than one contact shows a dash with a hint, never a
  guess. The invoice and bill lists can't filter by Class or Location, so with either filter on the column is
  left off and the report says why. Home rows stay blank. Home totals are the engine's. Known limit: the foreign
  balance is today's `due_amount` of documents dated by the as-of date (a payment after that date is not added back).
- **Gain/loss reports** (`features/fx-revaluation/`, report keys `realized-gain-loss`, `unrealized-gain-loss`, own
  screens in the report centre under Ledgers and accountant tools). Realized: `GET /api/ob/fx/reports/realized-gain-loss?from_date&to_date`,
  a by-type summary and one line per transaction linked to its form. Unrealized: `GET
/api/ob/fx/reports/unrealized-gain-loss?as_of_date&rates=EUR:1.25`, items (document or account, foreign open,
  booked home, rate, revalued home, gain/loss), `not_revalued` with its reason, and the run already posted for that
  date. Rates on the wire are a list `[{currency_code, rate}]` with 9 decimals, shown through `canonicalRate`.
- **Revalue now.** A dialog with the date and one rate per currency, prefilled from the report's rates (the stored
  rate on or before the date), editable, checked with `parseRate`. A currency can be left out (blank rate or "Leave
  EUR out") as long as one remains. Cancel and Close are disabled while it posts; after posting or voiding, the FX,
  report, register and account queries refresh. `POST /api/ob/fx/revaluations` takes
  `{ date, rates: { EUR: "1.25" } }`: the create DTO's `rates` is a map (only the responses use the list).
  History: `GET /api/ob/fx/revaluations` (newest first, voided included) with Void behind a confirm dialog
  (`POST /api/ob/fx/revaluations/:id/void`). Re-running a date voids the earlier run (engine), so the dialog says so.
- **Errors** in our words: `FX_REVALUATION_NOTHING_TO_POST`, `FX_REVALUATION_ALREADY_POSTED`,
  `FX_REVALUATION_ALREADY_VOIDED`, `FX_REVALUATION_RATE_UNUSED`, `FX_REVALUATION_INVALID_DATE_RANGE`,
  `EXCHANGE_RATE_REQUIRED`, `TRANSACTIONS_DATE_LOCKED`. Sample sessions: the reports say they need a company on the server.
- **Engine gaps (Team Sales).** `GET /api/ob/reports/transactions`: no `currency_code`, rate or foreign amount per
  line, so no foreign register balance. `GET /api/reports/receivable-aging-summary` / `payable-aging-summary`: no
  contact id, currency or foreign balance per contact. `GET /api/ob/reports/open-documents`: no currency or foreign
  amounts. `GET /api/ob/refund-receipts` (list): no `currency_code` / `exchange_rate`. `GET /api/customers`,
  `/api/vendors`: no home balance. `GET /api/sale-invoices`, `/api/bills`: no `due_amount_local`. `GET
/api/credit-notes`, `/api/vendor-credits`: no home value of `credits_remaining`.

#### fx-3b web: implementation notes (2026-12-15)

- **Rate defaults.** Every form's default rate (the currency box, Pay bills, transfers, bank deposits) comes from
  `GET /api/ob/fx/rates/resolve?currency_code&date` (query key `['fx', 'resolve', code, date]`), no longer from the
  client's copy of `/api/ob/fx/rates`. `EXCHANGE_RATE_REQUIRED` = no stored rate: the field stays empty and Save asks
  for one. A typed rate still wins until the contact changes, Save and new, or Clear.
- **Gain/loss preview.** Receive payment (new and `/payments/$id`), Pay bills (one call per foreign vendor payment)
  and the bill payment edit screen post the save body to `POST /api/ob/fx/payments/received/preview` or
  `/paid/preview` (plus `payment_id` on edit), 400 ms after the last change, only for a foreign payment with a valid
  rate and at least one amount. The hint ("Exchange gain on this payment: $2.00", home currency, positive = gain) is
  the engine's number; a failed preview shows nothing and never blocks Save. The engine's `null` = no gain or loss.
- **Open documents.** With multi-currency on, Receive payment lists `GET /api/ob/fx/payments/received/open-invoices
?customer_id&currency_code` (the customer's currency) and Pay bills reads `/paid/open-bills` (with `currency_code`
  when the payment account is foreign) for each bill's currency and home due amount, replacing the vendor-list
  lookup. Rows show the open balance and its home value (`due_amount_home`). Off: the upstream lists, unchanged.
- **Saved payments.** `/payments/$id` and `/bill-payments/$id` show the stored rate, currency and the posted
  `realized_gain_loss`. The bill payment edit screen gains the rate field (review finding 7 of #133) and sends
  `exchangeRate` on `PUT /api/bill-payments/:id`; an unchanged stored rate is sent back as is.
- **Transfers and bank deposits.** A transfer with one foreign side (or two in the same foreign currency) shows the
  rate and the home equivalent; the amount is in the foreign account's currency and `exchangeRate` goes on
  `POST /api/ob/transfers` (no `homeAmount`: one input, so they can't disagree). Two different foreign currencies are
  refused on the form. A deposit into a foreign account shows the rate (lines and cash back in its currency) and
  sends `exchangeRate` on `POST /api/ob/bank-deposits`.
- **Errors.** `CURRENCY_MISMATCH` names the field (documents vs account) and the allowed currencies from its payload;
  `AMBIGUOUS_FIELD`, `INVALID_EXCHANGE_RATE`, `EXCHANGE_RATE_REQUIRED` (with the currency and date) and
  `FOREIGN_CURRENCY_NOT_SUPPORTED` in our words. Request mappers never send `exchangeRate` and `exchange_rate`
  together (vitest). Expenses/checks and refund receipts stay home-only. Off: every screen as before.
- **Engine gaps.** Open-documents rows carry no `customer_id`/`vendor_id` or contact name (Pay bills joins them with
  the upstream bill list by id). Undeposited items (`GET /api/ob/bank-deposits/items`) have no `currency_code` and a
  foreign payment's `amount` is its home value, so a foreign deposit learns of a wrong-currency payment from
  `CURRENCY_MISMATCH` at save. The saved bank deposit has `currency_code` but no `exchange_rate`. The saved transfer and
  deposit views are unchanged (amounts as the engine returns them). The preview has no credits: Receive payment
  with credits and Pay bills vendors with a credit applied show no hint. The bill payment edit and receive payment edit
  screens show no home open balance, because they use the upstream lists. A deposit into a foreign account can't show
  its total in that currency while undeposited payments are ticked (their foreign amounts are unknown), so the header
  then shows only the home figure ("Deposit in USD").

## 4. Risks and open questions (recommended default; we decide)

| #   | Risk / question                                                                                                                                                             | Default                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Cash-basis foreign payments need a gain/loss leg when the rates differ.                                                                                                     | Added in slice 1 (R4). Existing data: none expected (web never sent rate ≠ 1), so no backfill; invariant proves it.                                                                                                                                                                                                                                                                                                                                                              |
| R2  | Float products rounded by MySQL to 3 dp leave sub-cent drift and A/R residues after full payment.                                                                           | Central balance guard + cent rounding in `LedgerStorage` (one upstream call), final-payment residual rule (R3). Residual beyond 0.005 × lines is an error, not silently absorbed.                                                                                                                                                                                                                                                                                                |
| R3  | `exchange_rate DECIMAL(13,9)` caps rates at 9999.99: home currencies like IDR/VND overflow.                                                                                 | Widen to DECIMAL(19,9) in slice 1 (one additive migration, keeps upstream column names).                                                                                                                                                                                                                                                                                                                                                                                         |
| R4  | Editing upstream GL builders conflicts with upstream syncs.                                                                                                                 | Keep upstream edits to single calls into `ob/Fx`; log each in UPSTREAM_DIFF.md.                                                                                                                                                                                                                                                                                                                                                                                                  |
| R5  | One gain/loss account vs separate unrealized account.                                                                                                                       | One "Exchange Gain or Loss" account (QBO-like); reports split by transaction type (`ObFxRevaluation` vs payments).                                                                                                                                                                                                                                                                                                                                                               |
| R6  | Rate feed: Open Exchange Rates needs an operator key (external, paid tiers).                                                                                                | Manual rates always work; feed stays optional and off. A scheduled daily fetch is a follow-up, not M8-FX. Owner only if they want a key.                                                                                                                                                                                                                                                                                                                                         |
| R7  | `ob/*` modules (customer deposits, online payments/Stripe, bank feed, credit card credits, statements) assume rate 1.                                                       | Reject foreign currency in slice 1 (R7); convert transfers, bank deposits, sales tax, receive-payment/pay-bills in slice 3; the rest become post-1.0 tickets.                                                                                                                                                                                                                                                                                                                    |
| R8  | Revaluation on reports dated after D+1 must not double count; re-running a date.                                                                                            | Auto-reversal on D+1; re-run voids the earlier run for that date first; closing-date (A1) rules apply to both journals.                                                                                                                                                                                                                                                                                                                                                          |
| R9  | Contact currency locked at create (engine) vs QBO "until first transaction".                                                                                                | Keep engine behaviour; UI says "currency can't be changed after the customer is saved".                                                                                                                                                                                                                                                                                                                                                                                          |
| R10 | Sales tax filing and 1099 must stay in home currency.                                                                                                                       | They read home amounts already (`ob/Vendor1099` uses `baseCents`); add a slice-3 test for the liability report.                                                                                                                                                                                                                                                                                                                                                                  |
| R11 | QBO import rejects foreign currencies (`QboPlanner.ts:321`).                                                                                                                | Out of scope; follow-up ticket "import foreign-currency contacts and open balances" after slice 4.                                                                                                                                                                                                                                                                                                                                                                               |
| R12 | Foreign bank balance in `Ledger.ts` is home / rate (float).                                                                                                                 | Registers/reports compute foreign balances by summing foreign amounts (store or derive `amount / rate` exactly per entry with BigInt); do not rely on `Ledger.ts:183`.                                                                                                                                                                                                                                                                                                           |
| R13 | Recurring invoices and estimates converted to invoices in a foreign currency: which rate?                                                                                   | Rate resolved at the generated document's date (not copied from the template); estimate conversion re-resolves unless the user edits.                                                                                                                                                                                                                                                                                                                                            |
| R14 | Applying or unapplying a credit note / vendor credit after a foreign document's payments did not re-post those payments.                                                    | Done (slice 1b): credit apply/unapply events re-post the sibling payments (`FxSiblingPaymentsSubscriber`).                                                                                                                                                                                                                                                                                                                                                                       |
| R15 | Progress invoices from a foreign estimate copied the estimate's rate.                                                                                                       | Done (slice 1b): `ProgressInvoicingService` resolves the rate at the invoice date (an entered rate wins).                                                                                                                                                                                                                                                                                                                                                                        |
| R16 | Time entries billed onto a foreign invoice carry home-currency rates.                                                                                                       | Slice 1b guard: refused with `TIME_FOREIGN_CURRENCY_UNSUPPORTED`. Follow-up: convert time at the invoice rate.                                                                                                                                                                                                                                                                                                                                                                   |
| R17 | A sibling re-post (R3) can change the posting of a payment dated in a closed period, e.g. an invoice written off in an open period after a partial payment in a closed one. | Current: the re-post goes through the engine's transactions-locking guard only when the payment's posted rows change; it is refused (TRANSACTIONS_DATE_LOCKED) unless the closing date is overridden, and the whole write-off or payment rolls back. Unchanged re-posts pass. Open: post the residual as an adjustment in the open period instead of refusing. The decision is isolated in `ob/Fx/fx-closed-period-policy.ts` (`CLOSED_PERIOD_REPOST_POLICY`, default `refuse`). |
| R18 | Foreign bank/card balances: the ledger stores home amounts only; home ÷ rate is ambiguous below rate 1 and wrong for rows in another currency.                              | Slice 1b: exact foreign per row from the source document (or home ÷ rate at rate ≥ 1, checked by converting back); otherwise the account is not revalued and is listed with the reason. Follow-up: store the foreign amount per ledger row (additive columns) so every foreign bank account can be revalued.                                                                                                                                                                     |
| R19 | Credit note / vendor credit refunds post the foreign amount as home (upstream `RefundCreditNoteGLEntries`).                                                                 | Slice 1b: refunds of foreign credits are refused. Follow-up: convert refunds at the credit's rate.                                                                                                                                                                                                                                                                                                                                                                               |
