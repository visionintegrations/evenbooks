/**
 * Evenbooks M7d: processing fee rules (design D2, D4). A fee posts as its own `ObPaymentFee`
 * document (Dr fee account / Cr the payment's deposit account) only when the payment did not land
 * in Undeposited Funds; there the fee stays a negative line on the A5 bank deposit.
 */
import { minorToMilli } from './Payments.money';

/**
 * `posted` = a fee document exists; `on_deposit` = left to the bank deposit (Undeposited Funds);
 * `unknown` = no usable fee from the provider; `zero` = the provider charged nothing;
 * `failed` = the engine refused the fee document (retried on a redelivery); `voided` = corrected.
 */
export type FeeStatus =
  | 'posted'
  | 'on_deposit'
  | 'unknown'
  | 'zero'
  | 'failed'
  | 'voided';

export const FEE_ERRORS = {
  FEE_ACCOUNT_INVALID: 'PAYMENT_FEE_ACCOUNT_INVALID',
  FEE_NOT_FOUND: 'PAYMENT_FEE_NOT_FOUND',
  FEE_ALREADY_VOIDED: 'PAYMENT_FEE_ALREADY_VOIDED',
  FEE_PERIOD_CLOSED: 'PAYMENT_FEE_PERIOD_CLOSED',
  FEE_RECONCILED: 'PAYMENT_FEE_RECONCILED',
  FEE_MATCHED: 'PAYMENT_FEE_MATCHED',
} as const;

export type FeeDecision =
  | { post: true; milli: number }
  | { post: false; status: FeeStatus };

export function decideFee(input: {
  depositIsUndepositedFunds: boolean;
  feeMinor: number | null | undefined;
  feeCurrency: string | null | undefined;
  intentCurrency: string;
  receivedMilli: number;
}): FeeDecision {
  if (input.depositIsUndepositedFunds) {
    return { post: false, status: 'on_deposit' };
  }
  const fee = input.feeMinor;
  if (
    typeof fee !== 'number' ||
    !Number.isSafeInteger(fee) ||
    fee < 0 ||
    String(input.feeCurrency || '').toUpperCase() !==
      input.intentCurrency.toUpperCase()
  ) {
    return { post: false, status: 'unknown' };
  }
  if (fee === 0) return { post: false, status: 'zero' };
  const milli = minorToMilli(fee, input.intentCurrency);
  if (milli > input.receivedMilli) return { post: false, status: 'unknown' };
  return { post: true, milli };
}
