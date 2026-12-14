# M8 P2: Money movement (bank deposit, transfer, credit card)

Status: design, 2026-12-14. Owner: Banking. Gaps G1, G11, G20 in `m8-web-parity.md` (section "P2").

## 1. Goal and acceptance

Four "+ New" forms in `packages/web` that move money between balance-sheet accounts without the classic UI:

| Form                 | Gap | Engine path                                |
| -------------------- | --- | ------------------------------------------ |
| Bank deposit         | G1  | existing `ob/bank-deposits` (A5)           |
| Transfer             | G11 | **new** guarded `ob/transfers` (2.2)       |
| Pay down credit card | G20 | **new** guarded `ob/transfers` (2.3)       |
| Credit card credit   | G20 | **new** `ob/credit-card-credits` (see 2.4) |

Acceptance:

- Bank deposit lists the items waiting in Undeposited Funds, the user ticks some, adds other funds lines and cash
  back, and saves one deposit. The ticked items leave Undeposited Funds; the bank account rises by the deposit total.
- A saved deposit, transfer, pay-down and card credit each appear as a match candidate for a bank-feed line on the
  right account (money in for deposits and card credits, money out of the bank for transfers and pay-downs).
- Every posting balances (trial balance and balance sheet tie after each form and after each void).
- Void keeps the document, posts reversing rows and (for deposits) releases the items back to Undeposited Funds.
  No posted row is hard-deleted.
- Each saved document opens again read-only with a Void action, and shows in the lists named in section 3.4.
- `python scripts/evenbooks/accounting_invariants.py <api>` passes with the new P2 checks (section 4).
- The PR updates `docs/evenbooks/ROADMAP.md`: M8b merged (#71); P2 in progress, then done.

## 2. Engine API per form

Wire format: responses are snake_case; request bodies may be sent camelCase (the A5 invariant checks do) and the web
mappers own the shape, as for every other `packages/web/src/data/engine/*.ts` module.

### 2.1 Bank deposit: existing (`packages/server/src/modules/ob/BankDeposits/`)

Controllers in `BankDeposits.controller.ts`; DTOs in `dtos/BankDeposit.dto.ts`; posting in `BankDeposits.service.ts`.

| Route                                     | Permission          | Notes                                                                                                                                                                                                                     |
| ----------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET ob/undeposited-funds`                | PaymentReceive.View | The Undeposited Funds account (seeded once).                                                                                                                                                                              |
| `GET ob/undeposited-funds/items`          | Cashflow.View       | `{type, id, date, number, reference_no, customer_id, customer_name, currency_code, amount}`; type = `payment_received`, `sale_receipt`, `customer_deposit` (B1). Amount is base currency, net of refunds; sorted by date. |
| `GET ob/undeposited-funds/reconciliation` | Cashflow.View       | Ledger balance vs items total.                                                                                                                                                                                            |
| `GET ob/bank-deposits`                    | Cashflow.View       | `?includeVoided&page&pageSize` (max 200) → `{deposits, pagination}`; deleted ones hidden.                                                                                                                                 |
| `GET ob/bank-deposits/:id`                | Cashflow.View       | Deposit with `lines` (ordered) and virtual `status` (`voided` or posted).                                                                                                                                                 |
| `POST ob/bank-deposits`                   | Cashflow.Create     | Create and post (one DB transaction).                                                                                                                                                                                     |
| `POST ob/bank-deposits/:id/void`          | Cashflow.Delete     | `{reason?}`. Reverses the stored GL rows, releases items, keeps the document.                                                                                                                                             |
| `DELETE ob/bank-deposits/:id`             | Cashflow.Delete     | Void (if needed) then soft-hide (`deleted_at`). Ledger keeps originals and reversal.                                                                                                                                      |

Create body: `depositAccountId` (bank or cash, active, base currency, not Undeposited Funds), `depositDate`,
`referenceNo?`, `memo?`, `branchId?`, `items?[{type, id}]`, `lines?[{accountId, amount, receivedFromId?, description?,
paymentMethod?, referenceNo?}]` (negative amount debits the line account), `cashBackAccountId?`, `cashBackAmount?`
(≥ 0), `cashBackMemo?`. Line and cash-back accounts may not be Undeposited Funds, the deposit account, A/R or A/P.

Errors (`BankDeposits.utils.ts` `BankDepositError`) the form must map to field messages: `DEPOSIT_EMPTY`,
`DEPOSIT_TOTAL_NOT_POSITIVE`, `DEPOSIT_ACCOUNT_INVALID`, `DEPOSIT_ACCOUNT_CURRENCY_UNSUPPORTED`,
`DEPOSIT_LINE_ACCOUNT_INVALID`, `DEPOSIT_LINE_AMOUNT_INVALID`, `DEPOSIT_LINE_CONTACT_INVALID`, `CASH_BACK_INVALID`,
`DEPOSIT_DATE_BEFORE_ITEM`, `UNDEPOSITED_ITEM_ALREADY_DEPOSITED` (also the race result), `UNDEPOSITED_ITEM_DUPLICATE`,
`UNDEPOSITED_ITEM_NOT_IN_UNDEPOSITED_FUNDS`. Closing-date lock applies (Financial group).

Posting: Dr deposit account (total); Cr Undeposited Funds per item; Cr (or Dr if negative) each other line; Dr
cash-back account. GL reference type `BankDeposit`. `DepositedTransactionGuard.subscriber.ts` blocks editing or
voiding a payment that sits in a live deposit (`TRANSACTION_DEPOSITED`).

Bank feed: `ob/BankFeed/BankDepositMatchType.service.ts` registers `BankDeposit` as a match type: a deposit not yet
matched can match money-in feed lines on its own deposit account. **No engine work needed.**

Gaps (accepted for P2, listed in section 7): no edit endpoint (change = void and re-enter, as A5 designed); base
currency only; no class/location per line (only `branchId` header); no attachments.

### 2.2 Transfer: existing (`packages/server/src/modules/BankingTransactions/`)

`POST banking/transactions` (`controllers/BankingTransactions.controller.ts`, DTO `dtos/CreateBankTransaction.dto.ts`,
service `commands/CreateBankTransaction.service.ts`). Body for a transfer:

```
{ date, transactionType: "transfer_to_account", cashflowAccountId: <from>, creditAccountId: <to>,
  amount, description: <memo>, referenceNo?, transactionNumber?, branchId?, publish: true }
```

`transactionType` is camel-cased by the validator, so `transfer_to_account` → `TransferToAccount` (direction Out,
`constants.ts`). GL (`commands/BankTransactionGL.ts`): Cr from-account, Dr to-account, same amount; reference type
`CashflowTransaction`. The to-account must be cash, bank or credit card (`CASHFLOW_TRANSACTION_TYPE_META`).
Read back with `GET banking/transactions/:id`.

**The web posts through `POST ob/transfers` instead** (`modules/ob/Transfers`, decided 2026-12-14, see 7.5). Body:
`{ date, fromAccountId, toAccountId, amount, memo?, referenceNo?, transactionNumber?, branchId?, kind? }` with
`kind` = `transfer` (default) or `pay_down_credit_card`. It refuses, with a 400 and these codes:
`TRANSFER_SAME_ACCOUNT` (from = to), `TRANSFER_AMOUNT_INVALID` (≤ 0, more than two decimals, not a number),
`TRANSFER_FROM_ACCOUNT_INVALID` / `TRANSFER_TO_ACCOUNT_INVALID` (missing, inactive, or not bank/cash/credit card;
pay-down: from bank or cash, to credit card), `TRANSFER_CURRENCY_UNSUPPORTED` (an account not in the home
currency). Then it calls the engine `CreateBankTransactionService` with `transaction_type: transfer_to_account`,
`publish: true`, so the result is the same published cashflow transaction as above (response = the engine record;
read back, void and match on the engine paths). The upstream `banking/transactions` route itself stays unguarded.

Void and delete: upstream `DELETE banking/transactions/:id` hard-deletes the row, its lines and GL rows
(`DeleteCashflowTransaction.service.ts`). A1 already stops that: `ob/Void/PostedDocumentGuard.interceptor.ts` refuses
DELETE of a published cashflow transaction (`POSTED_DOCUMENT_CANNOT_BE_DELETED`), and `VoidDocuments.registry.ts`
registers `CashflowTransaction` so `POST banking/transactions/:id/void` posts reversing rows and keeps the record as
voided. A transaction created from a feed line refuses void (uncategorize it instead). No edit endpoint upstream.

Bank feed: upstream `BankingMatching/queries/GetMatchedTransactionsByCashflow.ts` already offers cashflow
transactions as candidates, so a manual transfer matches the feed line on either account.

### 2.3 Pay down credit card: existing (same endpoint)

Same as 2.2 with `cashflowAccountId` = bank or cash account (paid from) and `creditAccountId` = the credit-card
account. GL: Cr bank, Dr credit card (liability falls). The form is a narrower Transfer: the "to" picker only lists
credit-card accounts, the "from" picker only bank and cash. Optional payee (the card issuer) is **not storable**:
cashflow transactions have no contact column. P2 drops the payee field (see 7). Web call:
`POST ob/transfers` with `kind: "pay_down_credit_card"`, `fromAccountId` = bank/cash, `toAccountId` = card.

### 2.4 Credit card credit: new `ob/credit-card-credits`

No clean upstream path: expenses reject a total ≤ 0 (`Expenses/commands/CommandExpenseValidator.service.ts`,
`TOTAL_AMOUNT_EQUALS_ZERO`); cashflow `OtherIncome` only credits income accounts and carries no payee; a vendor
credit hits A/P, not the card. A card credit is "a refund onto the card": Dr credit card, Cr expense (or other)
accounts, with a vendor as payee.

New module `packages/server/src/modules/ob/CreditCardCredits/`, built like `ob/BankDeposits` (same patterns:
`UnitOfWork`, `LedgerStorageService`, `TransactionsLockingGuard`, milli-unit maths, stored-row reversal):

- Tables (migration under the ob migrations folder): `ob_credit_card_credits` (id, card_account_id, payee_id,
  credit_date, reference_no, memo, total, currency_code, branch_id, user_id, voided_at, voided_by, void_reason,
  deleted_at, timestamps); `ob_credit_card_credit_lines` (id, credit_id, index, account_id, description, amount).
- Routes (permission subject Cashflow, like deposits): `GET ob/credit-card-credits`
  (`?includeVoided&cardAccountId&page&pageSize` → `{credits, pagination}`), `GET :id` (with ordered `lines` and
  virtual `status`), `POST`, `POST :id/void {reason?}`, `DELETE :id` (void + hide). Migration
  `20261228120000_ob_credit_card_credits`.
- Error codes: `CARD_CREDIT_NOT_FOUND` (404), `CARD_CREDIT_ALREADY_VOIDED`, `CARD_CREDIT_EMPTY`,
  `CARD_CREDIT_TOTAL_NOT_POSITIVE`, `CARD_CREDIT_ACCOUNT_INVALID`, `CARD_CREDIT_CURRENCY_UNSUPPORTED`,
  `CARD_CREDIT_LINE_ACCOUNT_INVALID`, `CARD_CREDIT_LINE_AMOUNT_INVALID`, `CARD_CREDIT_PAYEE_INVALID`. Amounts are
  whole cents (two decimals); a sub-cent amount fails DTO validation (400).
- Body: `cardAccountId` (active, type credit card, base currency), `payeeId?` (vendor), `creditDate`, `referenceNo?`,
  `memo?`, `branchId?`, `lines[{accountId, amount, description?}]` (≥ 1 line; line account not the card, A/R or A/P).
- Posting: Dr card (total), Cr each line (negative line debits it); reference type `CreditCardCredit`; contact on the
  rows = payee. Total must be > 0. Void = reverse stored rows, keep document.
- Bank feed: register a `CreditCardCreditMatchType` beside `BankDepositMatchType` (money-in lines on the card account).
- Tests first (unit spec on the pure entry builder + void spec), then the invariant check (section 4).

Item lines (products) are out of scope; category lines only.

## 3. Web (`packages/web`)

### 3.1 Menu and routes

`src/app/new-menu.ts` holds the entries. Today: Bank deposit and Pay down credit card and Credit card credit are
`available: false`; Transfer is `available: true` but falls through to `/new/$type` → `PlaceholderPage`
(`src/router.tsx`). The dashboard shortcut "Add bank deposit" (`DashboardPage.tsx`) points at `/new/bank-deposit`.

| Menu entry           | New route                                  | Page component (new)                     |
| -------------------- | ------------------------------------------ | ---------------------------------------- |
| Bank deposit         | `/bank-deposits/new`, `/bank-deposits/$id` | `features/money/BankDepositFormPage.tsx` |
| Transfer             | `/transfers/new`, `/transfers/$id`         | `features/money/TransferFormPage.tsx`    |
| Pay down credit card | `/pay-down-credit-card/new`, `/…/$id`      | `TransferFormPage` in pay-down mode      |
| Credit card credit   | `/credit-card-credits/new`, `/…/$id`       | `features/money/CardCreditFormPage.tsx`  |

`/deposits` is already taken by customer deposits (B1 retainers), hence `/bank-deposits`. Routes go under
`formLayout` like `/receive-payment`. Set each `to:` in `new-menu.ts`, flip `available` to true, and repoint the
dashboard shortcut.

### 3.2 Field order (workflow names only; all help text written in our own words)

- Bank deposit: Account, Date, Ref no.; a section headed in our words ("Payments waiting to be deposited"): checkbox,
  Received from, Date, Type, Ref no., Amount;
  then "Add funds" grid: Received from, Account, Description, Payment method, Ref no., Amount; then Memo,
  Cash back goes to, Cash back memo, Cash back amount; footer Total.
- Transfer: Transfer funds from (with balance), Transfer funds to (with balance), Transfer amount, Date, Memo.
- Pay down credit card: Which credit card, Amount, Date of payment, Bank account paid from, Memo.
- Credit card credit: Payee, Bank/Credit account, Payment date, Ref no., Category grid (Category, Description,
  Amount), Memo; footer Total.

### 3.3 Reuse

- Data layer: new `src/data/engine/money.ts` (mappers + calls, tests pin the wire shape like `deposits.test.ts`),
  add the ob paths to `ObPath` in `src/data/engine/http.ts`, queries in `src/data/queries.ts`, sample data in
  `src/mocks/api.ts` for the mock mode.
- Form shell, toasts, in-flight guard, money input, account combobox: as in `features/payments/ReceivePaymentPage.tsx`
  and `features/expenses/ExpenseFormPage.tsx` (`@/components/ui/combobox`, `input`, `checkbox`, `@/lib/money`,
  `@/lib/use-in-flight`, `@/lib/api/errors`).
- Card credit category grid: reuse `features/expenses/PurchaseGrids.tsx` (category grid only) and `purchase-lines.ts`.
- Deposit payment picker: same tick-list pattern as `payment-allocation.ts` (pure helper `deposit-selection.ts` with
  totals in integer cents, vitest-covered).
- Account filtering: `@/lib/accounts` (`EXPENSE_PAYMENT_TYPES` style constant `TRANSFER_ACCOUNT_TYPES`).

### 3.4 Where the documents show

- Deposits: Undeposited Funds balance drops (chart of accounts); bank balance rises; feed match candidates; GL and
  reconcile screens (label `Deposit` already in `src/data/banking/labels.ts`).
- Transfer / pay-down: both accounts' balances, reconcile screen, feed matches (label `Bank transaction`; rename to
  `Transfer` for the transfer types if the row carries the type).
- Card credit: add `CreditCardCredit: 'Credit card credit'` to `labels.ts`; card balance, expense report, vendor page
  transaction list if it reads GL rows by contact.
- An account register (G12) is a later slice; P2 does not build one.

## 4. Accounting rules and invariant checks

Rules: base currency only; totals > 0; every create posts one balanced ledger in one DB transaction; void reverses
the stored rows, never deletes; closing date blocks create and void on locked dates.

New `p2_checks()` in `scripts/evenbooks/accounting_invariants.py` (A5 already covers deposit maths, void and
re-deposit, so P2 adds only what is new):

1. Transfer 500 checking → savings: checking −500, savings +500, TB balances; void restores both; `DELETE` on the
   posted transfer returns `POSTED_DOCUMENT_CANNOT_BE_DELETED`; the record still exists as voided.
2. Pay down 300 checking → card: card liability −300, checking −300; void restores.
3. Card credit 80 (two lines 50 + 30) on the card with a vendor payee: card −80, both expense accounts −50/−30,
   rows carry the payee; void restores; DELETE hides the document but keeps original + reversal rows.
4. Card credit errors: total 0, non-card account, line account = card → 400.
5. Deposit through the bank feed: deposit appears in `ob/bank-feed/transactions/:id/matches` for a money-in line on
   its account; match it; deposit voiding is refused or unmatches per C1 rules (assert whichever C1 defines).
6. TB and balance sheet balance at the end of `p2_checks`.

## 5. Tests

- Server unit (Jest, beside the code): `ob/CreditCardCredits/CreditCardCredits.utils.spec.ts` (entry builder,
  negative line, unbalanced refusal), `CreditCardCredits.void.spec.ts`, `CreditCardCreditMatchType.spec.ts`.
- Server e2e (`packages/server/test/ob-money-movement.e2e-spec.ts`): card-credit create/void/delete; transfer
  create + void + DELETE refused; deposit create from a payment then match (deposits have no server e2e today).
- Web vitest: `money.test.ts` (wire mappers), `deposit-selection.test.ts`, `new-menu` visibility (the four items now
  available), field-level error mapping for the deposit error codes.
- Web Playwright (`packages/web/e2e/money-movement.spec.ts`, live stack): receive payment → bank deposit ticks it →
  it leaves the waiting list; transfer; pay down; card credit; void one of each. Reuse `e2e/session.ts`.

## 6. Slicing

One PR (preferred), in this order: (1) `ob/CreditCardCredits` engine, tests first, plus `UPSTREAM_DIFF.md` only if an
upstream file is touched (none expected; module registration is in the ob module list); (2) invariant `p2_checks`;
(3) web data layer + vitest; (4) Bank deposit form; (5) Transfer + pay-down form; (6) Card credit form;
(7) menu/dashboard wiring, Playwright spec; (8) ROADMAP M8 row: M8b merged (#71), P2 done. If review load is too
high, split engine (1-2) from web (3-8); the deposit and transfer forms do not depend on step 1.

## 7. Open questions and risks

Decided 2026-12-14 (Ryan, before engine step 1):

1. **Card credit: new `ob/` document.** `ob/CreditCardCredits` as proposed in 2.4 (Dr card, Cr category lines, vendor
   payee on every GL row, list/get/create/void/delete-as-void-then-hide, bank-feed match type). The cashflow and
   journal-entry options were rejected: wrong account class or no payee, or no form to reopen.
2. **No edit in P2.** All three paths are view + Void; the user voids and re-enters. Follow-up (not P2): a `PUT` that
   voids and replaces inside one DB transaction, for card credits, deposits and transfers.
3. **Pay down credit card has no payee field.** Cashflow transactions cannot store one; the web drops the field.
4. **Engine guard: yes.** A thin `POST ob/transfers` validates and then delegates to the engine cashflow create
   service (no upstream file edited; an `onTransactionCreating` subscriber was rejected because the bank-feed
   transfer flow also creates cashflow transfers and would be caught by rules meant for the form). It rejects
   from = to, non-positive or sub-cent amounts, and accounts outside bank/cash/credit card on either side.
   Pay-down uses the same endpoint with `kind: "pay_down_credit_card"` (to = credit card, from = bank/cash).
5. **Home currency only.** Transfers, pay-downs and card credits refuse a foreign-currency account with a clear
   error (`TRANSFER_CURRENCY_UNSUPPORTED`, `CARD_CREDIT_CURRENCY_UNSUPPORTED`).
6. (Checked) `ob/Vendor1099` reads only expense and bill-payment documents, so card credits never reach 1099 totals.

Follow-ups after P2: edit (`PUT`, void-and-replace) for the three documents; guard the raw upstream
`banking/transactions` route too if other clients post transfers there; foreign-currency transfers.

Original questions:

1. Card credit as a new `ob/` document (recommended) vs. a narrower option: post it as a cashflow `OtherIncome`
   (no payee, wrong account class) or as a journal entry (no form to reopen). Needs a decision before step 1.
2. Edit: none of the three engine paths has an edit endpoint. P2 offers read-only view + Void (re-enter to change).
   Add `PUT` later (void-and-replace inside one transaction) if users miss it.
3. Payee on Pay down credit card cannot be stored on a cashflow transaction. Drop it (recommended) or route pay-downs
   through the new card module too.
4. Multi-currency transfers and deposits are refused/unsupported; the web hides foreign-currency accounts.
5. Transfer from = to and non-cash from-account are only blocked in the web. An `ob/` guard subscriber on
   `events.cashflow.onTransactionCreating` would close it in the engine; cheap, optional.
6. Card credits and 1099: card payments are already out of 1099 totals; confirm `ob/Vendor1099` ignores the new
   reference type.
