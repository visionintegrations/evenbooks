/**
 * Evenbooks M7c: refund rules (design R6 and Q3). Full refunds only. A refund that succeeds at the
 * provider voids the Payment Received through A1 (reversing rows, the invoice reopens); a payment
 * already in a bank deposit is never voided automatically, the intent is flagged for review.
 */
import type { PaymentIntentStatus } from './models/ObPaymentIntent.model';
import { toMilli } from './Payments.money';

export const REFUND_ERRORS = {
  NOT_REFUNDABLE: 'PAYMENT_NOT_REFUNDABLE',
  IN_PROGRESS: 'PAYMENT_REFUND_IN_PROGRESS',
  ALREADY_REFUNDED: 'PAYMENT_ALREADY_REFUNDED',
  PROVIDER_REFUSED: 'PAYMENT_REFUND_FAILED',
  PROVIDER_UNAVAILABLE: 'PAYMENT_PROVIDER_UNAVAILABLE',
} as const;

export type RefundReviewReason =
  | 'refund_deposited'
  | 'refund_amount_mismatch'
  | 'refund_payment_voided'
  | 'refund_void_failed'
  /** The provider failed or canceled a pending refund: the payment stands and can be refunded again. */
  | 'refund_failed';

export class RefundRuleError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

/** A refund can be asked for only on a settled online payment, once. */
export function validateRefundRequest(intent: {
  status: PaymentIntentStatus;
  paymentReceivedId?: number | null;
  providerRef?: string | null;
}): void {
  if (intent.status === 'refunding') {
    throw new RefundRuleError(REFUND_ERRORS.IN_PROGRESS);
  }
  if (intent.status === 'refunded') {
    throw new RefundRuleError(REFUND_ERRORS.ALREADY_REFUNDED);
  }
  if (
    intent.status !== 'succeeded' ||
    !intent.paymentReceivedId ||
    !intent.providerRef
  ) {
    throw new RefundRuleError(REFUND_ERRORS.NOT_REFUNDABLE);
  }
}

/** The full amount received (applied + customer credit), in milli-units. */
export function refundAmountMilli(intent: {
  receivedAmount?: number | string | null;
}): number {
  const milli =
    intent.receivedAmount === null || intent.receivedAmount === undefined
      ? 0
      : toMilli(intent.receivedAmount);
  if (!Number.isSafeInteger(milli) || milli <= 0) {
    throw new RefundRuleError(REFUND_ERRORS.NOT_REFUNDABLE);
  }
  return milli;
}

export type RefundDecision =
  | { action: 'void'; reason: null }
  | { action: 'flag'; reason: RefundReviewReason }
  | { action: 'ignore'; reason: string };

/** What a verified `refund.succeeded` event does to the books. */
export function decideRefundEvent(input: {
  status: PaymentIntentStatus;
  paymentReceivedId?: number | null;
  expectedMilli: number;
  eventMilli: number;
  currencyMatches: boolean;
  deposited: boolean;
  paymentVoided: boolean;
}): RefundDecision {
  if (input.status === 'refunded') {
    return { action: 'ignore', reason: 'already refunded' };
  }
  if (
    !input.paymentReceivedId ||
    (input.status !== 'succeeded' && input.status !== 'refunding')
  ) {
    return { action: 'ignore', reason: 'no payment to refund' };
  }
  if (!input.currencyMatches || input.eventMilli !== input.expectedMilli) {
    return { action: 'flag', reason: 'refund_amount_mismatch' };
  }
  if (input.paymentVoided) {
    return { action: 'flag', reason: 'refund_payment_voided' };
  }
  if (input.deposited) {
    return { action: 'flag', reason: 'refund_deposited' };
  }
  return { action: 'void', reason: null };
}
