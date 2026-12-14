# M7d: Stripe follow-ups (processing fees, partial refunds, web Refund action)

Status: engine and web Refund action built 2026-12-14 (branch `ws/m7d-refunds-fees`, PR #63). One PR, after M7c (#47). Builds on `m7-portal-payments.md` (M7a-c), A1 void, A5 deposits.
Read with `KNOWN_ISSUES.md` § "M7c Stripe adapter and refunds"; the items this slice closes are listed at the end.

Constraint: no Stripe sandbox keys. Everything is exercised through the test provider (`testOutcome`, a new `fee`
and a new simulated provider refund) and Stripe fixture events signed with `generateTestHeaderString`.

## Starting point (main, b038fec3e)

- A settled online payment is an engine Payment Received (PR): Dr deposit account / Cr A/R. Deposit account =
  Settings -> Payments `deposit_account_id`, default Undeposited Funds (UF). `feeAmount` is stored on the intent
  but nothing posts it; Stripe events always carry `feeMinor: null`.
- `POST /api/ob/payments/intents/:id/refund` refunds the full `receivedAmount` only. On `refund.succeeded` the PR is
  voided through A1 inside the settlement transaction; a deposited PR is flagged `refund_deposited`; a partial
  amount is flagged `refund_amount_mismatch` and the intent stays `refunding`.
- Intent `status` is `varchar(12)`: `succeeded | refunding | refunded | ...`.
- A5 already owns a document with its own GL reference type (`BankDeposit`): rows committed through
  `LedgerStorageService`, voided with `reverseStoredRows`. M7d copies that pattern for its two new documents.

## Orchestrator decisions (2026-12-14)

- No "closed period -> post a refund document" fallback: a refused A1 void keeps `refund_void_failed`.
- Credit first for partial refunds (D6) stands.
- Refund documents are not voidable in this slice; corrections go through a journal entry (KNOWN_ISSUES M7d).
- Refunds of deposited payments stay flagged (Q3 undecided, D8).
- Stripe `lookupFee` is unit-tested against fixtures only (no sandbox).

## Decisions

### D1. Fee account: a setting with a seeded default

Settings -> Payments gains `fee_account_id` (settings group `ob_payments`, no migration). Unset = an expense account
"Payment processing fees" (slug `ob-payment-processing-fees`), created on first use with an `ensureAccount` like
UF's. Must be an expense-type account in the base currency (`PAYMENT_FEE_ACCOUNT_INVALID`).
_Why:_ the upstream "Bank Fees and Charges" is for bank charges; a separate account keeps processor cost visible in
the P&L, and a setting lets an accountant point it anywhere without code.

### D2. When fees post: at settlement, only when the deposit account is not Undeposited Funds

- Deposit account = UF (default): no fee document. Intent `fee_status = 'on_deposit'`; the fee stays the user's
  negative line on the A5 bank deposit, as today.
- Any other deposit account (a clearing "other current asset", or a bank account): post an `ObPaymentFee` document,
  Dr fee account / Cr the PR's deposit account, dated the PR's payment date, for the provider's fee.

_Why:_ the gross lands in the deposit account at settlement, so the fee leaves the same account at the same moment.
UF is excluded because A5's rule "UF balance = sum of undeposited items" would break if fees were taken out of UF
outside a deposit. Posting at deposit time would need the payout's fee breakdown (a payouts feature, out of scope).

### D3. Fee is its own balanced document, posted after the payment commits

- New table `ob_payment_fees` (one live row per intent: unique `intent_id`), GL `reference_type = 'ObPaymentFee'`.
- `PaymentFeeService.ensureFee(intentId, eventFeeMinor)` runs after `settleEvent` commits a `payment.succeeded`, under
  the same `KeyedLock`, in its own transaction (lock intent, insert fee row, commit ledger). Idempotent: an existing
  row = no-op. The `duplicate` branch of `settleEvent` also calls it, so a redelivered webhook heals a crash between
  the payment commit and the fee.
- A refused fee (closed period, account gone) never undoes the payment: `fee_status = 'failed'` plus a log line.
  _Why:_ a provider lookup (D4) must not run inside the payment transaction (M7c rule: provider calls outside DB
  transactions), and a separate document keeps the PR identical to every other engine PR.

### D4. Where the fee comes from

- Port: `ProviderEvent.feeMinor` (already exists) **or** a new optional port method
  `lookupFee(providerRef): Promise<{ feeMinor: number; currency: string; ref: string } | null>`.
- Test provider: `POST /ob/payments/test-checkout/:ref/approve` takes an optional `fee` ("3.20"), signed into the
  event as `feeMinor`. No `lookupFee`.
- Stripe: `verifyWebhook` stays synchronous and keeps `feeMinor: null`; `lookupFee` retrieves the Checkout Session with
  `expand: ['payment_intent.latest_charge.balance_transaction']` and returns `balance_transaction.fee` / `.currency`
  / `.id`. Unit-tested with a mocked client and a recorded balance-transaction fixture.
- Missing, negative, larger than the received amount, or in another currency than the intent: no document,
  `fee_status = 'unknown'` (the user posts it by hand). `fee_status` is its own column so it never overwrites the
  intent's single `review_reason`.
  _Why:_ checkout events carry no fee; the balance transaction is the only source of truth, and keeping the lookup
  behind the port keeps the settlement code provider-free and testable with the test provider.

### D5. Fees and refunds

The fee document is **not** reversed on a full or partial refund: Stripe keeps the processing fee on refunds.
`POST /api/ob/payments/fees/:id/void` (reverse stored rows, keep the document, `voided_at`) exists for corrections
only. _Why:_ reversing it would understate cost and leave the clearing account off from the Stripe balance by the fee.

### D6. Refund documents: one table, three outcomes

Every refund, requested in Evenbooks or reported by the provider, gets a row in `ob_payment_refunds` (see Migration).
On a confirmed refund (`refund.succeeded`) the settlement service picks one outcome (`kind`):

| Situation                                                             | `kind`     | Books                                        |
| --------------------------------------------------------------------- | ---------- | -------------------------------------------- |
| First refund and amount = received amount, PR not deposited           | `void`     | A1 void of the PR (M7c behaviour, unchanged) |
| Anything else that fits the refundable balance, PR not deposited      | `document` | `ObPaymentRefund` GL rows (below)            |
| PR in a live bank deposit (Q3), or amount over the refundable balance | `none`     | nothing; intent flagged                      |

Refund document GL (`reference_type = 'ObPaymentRefund'`), dated the refund date in the org timezone, moved to the
day after the closing date like R8: **Dr A/R (customer contact) / Cr the PR's deposit account**, amount = refund.
In the same transaction, under `forUpdate` on the invoice:

- **Credit first, then invoice.** `credit_part = min(amount, live unapplied credit on the PR minus earlier credit
parts)`; `applied_part = amount - credit_part`. The invoice's `payment_amount` drops by `applied_part`, so the
  invoice reopens (engine status follows `payment_amount`). Credit is read from the live PR (entries now), not from
  `intent.applied_amount`, because A5 may have applied that credit elsewhere since.
- `ob_payment_refunds` stores `credit_part` and `applied_part`; A5 `CustomerCredits` subtracts live `credit_part`s
  from a PR's unapplied credit.
- When a closed period or reconciliation refuses a full refund's A1 void, the M7c behaviour stays: the intent is
  flagged `refund_void_failed` (no fallback document; orchestrator decision). `DOCUMENT_HAS_DEPENDANTS` stays
  `refund_deposited`.
- **Not built yet (follow-up):** posting a refund document when the A1 void of a full refund is refused. Today such a
  refund stays flagged `refund_void_failed` and the user corrects it by hand.
- If the credit was applied elsewhere by A5 and the rest exceeds this invoice's payment line, the refund posts
  nothing (`kind = 'none'`), flagged `refund_credit_used`.
  _Why:_ the M7c void path stays for the common full refund (its invariant stays green). A void cannot express a part,
  and editing a posted PR would rewrite history; a separate document reverses only what left. Credit-first refunds what
  the customer overpaid before reopening their invoice, which is what a bookkeeper expects.

### D7. Guards that keep the books consistent

- A PR with a live `document` refund cannot be voided (A1 descriptor `dependantRows`; `VoidDependantRow` gains an
  optional `where`, Evenbooks-owned) or edited/deleted (new `RefundedPaymentGuard` subscriber, same shape as A5's
  `DepositedTransactionGuard`). Message: "This payment has refunds recorded against it."
- A5: a PR's undeposited amount = PR amount minus its live `document` refunds credited to UF; a PR netted to zero is
  not listed. So UF = sum of undeposited items still holds, and the later deposit takes the net (what Stripe pays out).
- Refund documents are not voidable in M7d (money has left the provider); corrections go through a journal entry.

### D8. Deposited payments (Q3): keep the M7c flag

A refund (full or partial) of a PR in a live bank deposit posts nothing: `kind = 'none'`, intent flagged
`refund_deposited`, `refunded_amount` still increases (the money left the provider). _Why:_ posting against the bank
deposit is the open Q3 accounting decision; no obviously better rule than "the user decides" without it.

### D9. Intent state machine: no new status

`ob_payment_intents.refunded_amount DECIMAL(13,3) NOT NULL DEFAULT 0` tracks money returned at the provider.

- `succeeded` -> `refunding` (claim, one Evenbooks refund in flight per intent) -> `succeeded` (confirmed partial, or
  failed/refused: flagged `refund_failed`) or `refunded` (when `refunded_amount = received_amount`).
- `refundable = received_amount - refunded_amount`. The view adds `refundedAmount`, `refundableAmount`,
  `refundState: none | partial | full`.
  _Why:_ `partially_refunded` (18 chars) does not fit the 12-character column, and "the payment stands" is exactly what
  `succeeded` already means to every M7a-c branch; a derived `refundState` gives the UI the label.

### D10. Idempotency and matching

- Refund rows: unique `attempt_id` (one per Evenbooks request, created before the provider call) and unique
  `(provider, provider_refund_id)`. A second event for a known refund id whose row is already final = `ignored`;
  event-id claims (`ob_payment_events`) stay as the first gate.
- The attempt id travels as refund metadata `ob_refund_attempt` (Stripe and the test provider). `refund.succeeded` /
  `refund.failed` match by `provider_refund_id`, else by `ob_refund_attempt`. This removes the M7c 409 case "failed
  before its id was saved" for M7d refunds; the 409 stays only for an event with neither (pre-M7d in-flight refunds).
- **Provider-started refunds** (Stripe dashboard): an event with no matching row creates one (`source = 'provider'`,
  no attempt id) and is settled by the same table (D6). Stripe dashboard refunds carry no `ob_provider_ref`, so at
  payment settlement the Stripe event's `payment_intent` id is written as a second `ob_payment_routes` row
  (`ProviderEvent.altRefs`); the adapter maps a metadata-less refund to `providerRef = <payment_intent id>`.
  Cap rule: confirmed refunds apply in arrival order against `received - refunded`; one that does not fit is
  `kind = 'none'`, flagged `refund_amount_mismatch` (Stripe itself caps refunds at the charge, so this means drift).
- `refund.failed` for a row: row `failed`, intent back to `succeeded` only if that row is the one in flight, flagged
  `refund_failed`; `refunded_amount` untouched. Refused at once: same as M7c (`release`, 502).

## API

- `POST /api/ob/payments/intents/:id/refund` body `{ amount?: "50.00", reason?: string(<=500), testOutcome? }`.
  `amount` defaults to the refundable balance. Rules: `0 < amount <= refundable` and exact in the currency's minor
  units. Errors: `PAYMENT_REFUND_AMOUNT_INVALID` (400), `PAYMENT_REFUND_EXCEEDS_BALANCE` (409), plus M7c's
  `PAYMENT_REFUND_IN_PROGRESS`, `PAYMENT_ALREADY_REFUNDED`, `PAYMENT_NOT_REFUNDABLE` (409),
  `PAYMENT_PROVIDER_UNAVAILABLE` (409), `PAYMENT_REFUND_FAILED` (502).
- `GET /api/ob/payments/intents` gains `payment_received_id` and `refundable=true` filters; the view adds the D9
  fields, `feeAmount`, `feeStatus`, and `providerEnabled` (the intent's provider is configured now).
- `GET /api/ob/payments/intents/:id/refunds` (history), `GET /api/ob/payments/intents/:id/fees`,
  `POST /api/ob/payments/fees/:id/void` `{ reason? }` (`PAYMENT_FEE_NOT_FOUND` 404, `PAYMENT_FEE_ALREADY_VOIDED` 409,
  `PAYMENT_FEE_PERIOD_CLOSED` 409).
- `PUT /api/ob/payments/settings` accepts `feeAccountId` (`PAYMENT_FEE_ACCOUNT_INVALID` 400 unless an expense or
  other expense account in the base currency); `GET` returns `feeAccountId`, `feeAccountName`.
- Test provider only: `approve` takes `fee`; new `POST /ob/payments/test-checkout/:ref/provider-refund
{ amount, outcome? }` delivers a signed refund event with no attempt id (simulates a dashboard refund) and returns
  `{ refundId, status, result, delivery }`.
- **Permissions:** refund, fee void: `PaymentReceive` Delete (as A1 void and M7c refund; one rule for "undo money
  received"). Intents/refunds/fees reads: `PaymentReceive` View. Fee account setting: `Preferences` Mutate.
- `fee_status` values: `posted | on_deposit | unknown | zero | failed | voided` (null before the payment settles).

### API for the web (snake_case on the wire)

Refund request: `POST /api/ob/payments/intents/:id/refund` with `{ "amount": "50.00", "reason": "..." }` (both
optional). 200 response:

```json
{
  "data": {
    "id": 12,
    "status": "succeeded",
    "payment_received_id": 40,
    "received_amount": 200,
    "refunded_amount": 50,
    "refundable_amount": 150,
    "refund_state": "partial",
    "fee_amount": null,
    "fee_status": "on_deposit",
    "provider_enabled": true,
    "needs_review": false,
    "review_reason": null,
    "...": "other M7a-c intent fields"
  },
  "refund": {
    "id": 31,
    "amount": 50,
    "credit_part": 0,
    "applied_part": 50,
    "kind": "document",
    "status": "succeeded",
    "provider_status": "pending",
    "provider_refund_id": "tr_...",
    "review_reason": null,
    "reason": "...",
    "source": "app",
    "refund_date": null
  },
  "delivery": { "result": "posted", "...": "test provider only" }
}
```

- `refund.status`: `requested | pending | succeeded | failed` (the row). With Stripe a refund is usually `pending`
  in this response and settles by webhook; refetch the intent. `refund.kind` once settled: `void` (first full
  refund, payment voided), `document` (refund document posted), `none` (nothing posted; see `review_reason`).
- Toast "record it yourself" when `data.review_reason === 'refund_deposited'` (or `refund.kind === 'none'`).
- `data.status === 'refunding'` = a refund in flight (show "Refund in progress", disabled). `refundable_amount` is
  the dialog default and maximum. `provider_enabled === false` = disabled with the hint.
- Errors are `{ errors: [{ type, message }] }`: `PAYMENT_REFUND_AMOUNT_INVALID` (400), `PAYMENT_REFUND_EXCEEDS_BALANCE`,
  `PAYMENT_REFUND_IN_PROGRESS`, `PAYMENT_ALREADY_REFUNDED`, `PAYMENT_NOT_REFUNDABLE`, `PAYMENT_PROVIDER_UNAVAILABLE`
  (409), `PAYMENT_REFUND_FAILED` (502, nothing changed), `PAYMENT_INTENT_NOT_FOUND` (404).
- Rows for the Refund action: `GET /api/ob/payments/intents?refundable=true` (status `succeeded` or `refunding`,
  `received_amount > refunded_amount`), keyed by `payment_received_id`.
- History: `GET /api/ob/payments/intents/:id/refunds` -> `{ data: [refund, ...] }` newest first.

## Migration

Tenant migration `20261223120000_ob_payment_refunds_fees.ts` (later than `20261222120000`):

- `ob_payment_intents`: `refunded_amount DECIMAL(13,3) NOT NULL DEFAULT 0`, `fee_status VARCHAR(12) NULL`.
  Backfill: `refunded_amount = received_amount` where `status = 'refunded'`.
- `ob_payment_refunds`: `id`, `intent_id` (idx), `payment_received_id`, `provider`, `attempt_id VARCHAR(32) NULL
UNIQUE`, `provider_refund_id VARCHAR(100) NULL`, unique (`provider`, `provider_refund_id`), `amount`,
  `credit_part`, `applied_part` (all `DECIMAL(13,3)`), `currency_code`, `status` (`requested | pending | succeeded |
failed`), `kind` (`void | document | none`, null until confirmed), `deposit_account_id`, `refund_date`,
  `reason VARCHAR(500)`, `review_reason`, `source` (`app | provider`), `requested_by`, `completed_at`, timestamps.
  Never deleted. Backfill one `kind = 'void'` row per M7c-refunded intent so history is complete.
- `ob_payment_fees`: `id`, `intent_id` UNIQUE, `payment_received_id`, `fee_account_id`, `deposit_account_id`,
  `amount DECIMAL(13,3)`, `currency_code`, `fee_date`, `provider_fee_ref VARCHAR(100)`, `voided_at`, `voided_by`,
  `void_reason`, timestamps.
- Upstream files: none expected. `UPSTREAM_DIFF.md` gets a line only if that changes.

## Web: Refund action (`packages/web`)

There is no Payment Received detail screen in `packages/web`; "Money received" rows open the customer. The action
goes where those rows are listed:

- **Sales transactions** (`AllSalesPage`) Action column and the **customer detail** transaction list: a payment row
  backed by an online intent with `refundableAmount > 0` shows **Refund** (beside View). Online rows are found with
  one `GET /ob/payments/intents?refundable=true` query (`q.onlinePayments()`, `ds().onlinePayments()`), keyed by
  `paymentReceivedId`. Shown only when `can('PaymentReceive', 'Delete')`. Sample-data mode: no online payments, no
  action.
- **Dialog** `features/payments/RefundOnlinePaymentDialog.tsx` (our wording): title "Refund online payment"; read-only
  lines "Received", "Already refunded", "Can still refund"; **Amount** (money input, defaults to the refundable
  balance, validated `0 < amount <= refundable` client-side); **Reason** (optional, 500 chars); note "The money goes
  back to the customer's card or bank account. This can't be undone here."; buttons Cancel / "Refund {amount}".
- **Disabled** when `providerEnabled` is false: the action renders disabled with the hint "The payment provider isn't
  set up on this server, so refunds can't be sent from here." A `refunding` intent shows "Refund in progress"
  (disabled).
- **Errors** map through `lib/api/errors.ts`: exceeds balance / in progress / already refunded refetch and show the
  new balance; 502 "The payment provider didn't accept the refund. Nothing was changed; try again later."; a
  `refund_deposited` result shows a toast "Refund sent. This payment is in a bank deposit, so record the refund in
  your books yourself." On success: toast "Refund of {amount} sent", invalidate `SALES_KEYS` and the intents key.
- **Playwright** `packages/web/e2e/online-refund.spec.ts` (engine, test provider): create invoice 200 -> share link
  -> pay -> test-checkout approve -> Sales transactions shows Refund -> refund 50 -> invoice balance 50, row still
  refundable 150 -> refund the rest (default amount) -> Refund action gone, invoice balance 200. A second test stubs
  the intents response with `providerEnabled: false` and checks the disabled state. The spec `test.skip`s with a
  reason when `GET /ob/payments/settings` lists no enabled test provider; the web-e2e workflow must set
  `OB_PAYMENTS_TEST_PROVIDER=true` on its engine so it actually runs in CI.
- Vitest: dialog (default amount, validation, disabled state, error mapping) and the row-mapping helper.

## Tests (written first)

Unit (server, `modules/ob/Payments/`):

- `Payments.refund.spec.ts`: `validateRefundAmount` (default, zero, over balance, sub-minor digits, JPY), `splitRefund`
  credit-first, `decideRefundEvent` new table (full-first -> void, partial -> document, over-cap -> none/mismatch,
  deposited -> none/deposited, known refund id -> ignore).
- `Payments.fees.spec.ts`: `decideFee` (UF -> on_deposit, null -> unknown, fee > received, currency mismatch,
  clearing/bank -> post).
- `PaymentRefund.service.spec.ts`: attempt row before the provider call, metadata carries `ob_refund_attempt`,
  one in flight, refusal releases, amount passed in minor units.
- `PaymentSettlement.service.spec.ts`: refund document rows balanced, invoice `payment_amount` decrement, two partials
  to `refunded`, provider-started refund, `refund.failed` matched by attempt without saved id (no 409), closed-period
  void falls back to a document.
- `PaymentFee.service.spec.ts`: posts once, duplicate-path heal, failure keeps the payment.
- `stripe.provider.spec.ts`: signed fixtures for a partial refund, a dashboard refund without metadata (maps to the
  `payment_intent` route), attempt metadata; `lookupFee` with a mocked balance transaction; `altRefs` on checkout.
- `TestPaymentProvider.spec.ts` (fee, provider refund), `Payments.migrations.spec.ts`, `UndepositedSources.spec.ts`
  (net of refunds), `RefundedPaymentGuard` spec, Void registry `where` spec.

Server e2e: extend `test/ob-payments-refund.e2e-spec.ts` (partial, multiple, over-cap, deposited partial, provider
refund) and add `test/ob-payments-fees.e2e-spec.ts` (clearing vs UF, replay, fee void).

Invariants (`scripts/evenbooks/accounting_invariants.py`, M7d block, SKIP when the test provider is off):

- `m7_fee_posting`: deposit account = a new clearing account; pay 100 with fee 3.20 -> one fee document, balanced,
  clearing = 96.80, fee account +3.20; replay -> no second fee; with UF -> no fee document, `fee_status on_deposit`;
  full refund -> fee stands, clearing = -3.20.
- `m7_partial_refund_balances`: pay 200 to UF, refund 50 -> Dr A/R 50 / Cr UF 50 balanced, invoice due 50, intent
  `succeeded` with 150 refundable; refund 150 -> due 200, `refunded`, PR not voided, A/R and UF back to start; a
  third refund 409; replays `duplicate`; A1 void of the PR refused; A5 UF balance = undeposited items.
- `m7_refund_credit_first`: overpaid payment (R3) refund of the credit part leaves the invoice paid.
- `m7_provider_refund`: simulated dashboard refund of 30 posts one document; the same refund id again changes nothing.
- `m7_partial_refund_deposited`: deposited PR partial refund posts nothing, flagged `refund_deposited`.
- `m7_refund_voids_payment` (M7c) must stay green unchanged.

## Out of scope

Disputes and chargebacks (`charge.dispute.*`); payouts / automatic bank deposits from Stripe payouts; posting the fee
inside an A5 deposit automatically (a pre-filled fee line is a P2 follow-up); voiding refund documents; refunds of
deposited payments with an accounting rule (Q3); foreign-currency refunds (Q2); the ambiguous create-refund network
error lookup (stays in KNOWN_ISSUES, though `ob_refund_attempt` metadata now makes it possible); refunds of
non-online payments; a Payment Received detail screen; live Stripe sandbox testing (needs keys from a human).

## KNOWN_ISSUES after M7d

Closes: fees not posted; full refunds only; refund id 409 for new refunds; no web Refund action. Keeps: Q3 deposited
refunds; ambiguous network error; disputes; no live Stripe test; dashboard refunds of payments settled before M7d
(no `payment_intent` route) are still ignored.
