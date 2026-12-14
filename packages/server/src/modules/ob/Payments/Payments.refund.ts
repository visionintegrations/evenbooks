/**
 * Evenbooks M7c/M7d: refund rules (design R6, Q3, M7d D6-D10). A first refund of the whole amount
 * voids the Payment Received through A1 (M7c); any other refund that fits the refundable balance
 * posts a refund document (Dr A/R / Cr deposit account). A payment already in a bank deposit is
 * never touched automatically: the intent is flagged for review.
 */
import type { PaymentIntentStatus } from './models/ObPaymentIntent.model';
import { currencyExponent, toMilli } from './Payments.money';

export const REFUND_ERRORS = {
  NOT_REFUNDABLE: 'PAYMENT_NOT_REFUNDABLE',
  IN_PROGRESS: 'PAYMENT_REFUND_IN_PROGRESS',
  ALREADY_REFUNDED: 'PAYMENT_ALREADY_REFUNDED',
  PROVIDER_REFUSED: 'PAYMENT_REFUND_FAILED',
  PROVIDER_UNAVAILABLE: 'PAYMENT_PROVIDER_UNAVAILABLE',
  /** M7d: zero, negative, malformed or finer than the currency's minor unit. */
  AMOUNT_INVALID: 'PAYMENT_REFUND_AMOUNT_INVALID',
  /** M7d: more than the refundable balance (received minus refunded). */
  EXCEEDS_BALANCE: 'PAYMENT_REFUND_EXCEEDS_BALANCE',
} as const;

export type RefundReviewReason =
  | 'refund_deposited'
  | 'refund_amount_mismatch'
  | 'refund_payment_voided'
  | 'refund_void_failed'
  /** M7d: the customer credit of the payment was applied elsewhere, so the refund cannot reopen the invoice. */
  | 'refund_credit_used'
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

const AMOUNT_TEXT = /^\d{1,10}(\.\d{1,3})?$/;

/**
 * M7d: the amount of a refund request, in milli-units. Empty = the whole refundable balance.
 * Rules: `0 < amount <= refundable`, and exact in the currency's minor units.
 */
export function validateRefundAmount(
  requested: string | null | undefined,
  refundableMilli: number,
  currency: string,
): number {
  if (!Number.isSafeInteger(refundableMilli) || refundableMilli <= 0) {
    throw new RefundRuleError(REFUND_ERRORS.ALREADY_REFUNDED);
  }
  if (requested === undefined || requested === null || requested === '') {
    return refundableMilli;
  }
  const text = String(requested).trim();
  if (!AMOUNT_TEXT.test(text)) {
    throw new RefundRuleError(REFUND_ERRORS.AMOUNT_INVALID);
  }
  const milli = toMilli(text);
  const factor = 10 ** (3 - currencyExponent(currency));
  if (milli <= 0 || milli % factor !== 0) {
    throw new RefundRuleError(REFUND_ERRORS.AMOUNT_INVALID);
  }
  if (milli > refundableMilli) {
    throw new RefundRuleError(REFUND_ERRORS.EXCEEDS_BALANCE);
  }
  return milli;
}

/** M7d: credit first, then the invoice. `creditAvailableMilli` = live unapplied credit left. */
export function splitRefund(
  amountMilli: number,
  creditAvailableMilli: number,
): { creditMilli: number; appliedMilli: number } {
  const creditMilli = Math.max(0, Math.min(amountMilli, creditAvailableMilli));
  return { creditMilli, appliedMilli: amountMilli - creditMilli };
}

export type RefundState = 'none' | 'partial' | 'full';

/** M7d (D9): the label the UI shows; the intent status stays `succeeded` for a partial refund. */
export function refundState(
  receivedMilli: number,
  refundedMilli: number,
): RefundState {
  if (refundedMilli <= 0) return 'none';
  return refundedMilli >= receivedMilli ? 'full' : 'partial';
}

export type RefundKind = 'void' | 'document' | 'none';

export type RefundDecision =
  | { action: 'apply'; kind: RefundKind; reason: RefundReviewReason | null }
  | { action: 'ignore'; reason: string };

/** What a verified `refund.succeeded` event does to the books (M7d D6). */
export function decideRefundEvent(input: {
  status: PaymentIntentStatus;
  paymentReceivedId?: number | null;
  receivedMilli: number;
  /** Confirmed refunds so far (before this one). */
  refundedMilli: number;
  eventMilli: number;
  currencyMatches: boolean;
  deposited: boolean;
  paymentVoided: boolean;
  /** No refund of this payment was confirmed before. */
  firstRefund: boolean;
  /** The refund row this event matches is already succeeded or failed. */
  rowFinal: boolean;
}): RefundDecision {
  if (input.rowFinal) {
    return { action: 'ignore', reason: 'refund already settled' };
  }
  if (input.status === 'refunded') {
    return { action: 'ignore', reason: 'already refunded' };
  }
  if (
    !input.paymentReceivedId ||
    (input.status !== 'succeeded' && input.status !== 'refunding')
  ) {
    return { action: 'ignore', reason: 'no payment to refund' };
  }
  const refundable = input.receivedMilli - input.refundedMilli;
  if (
    !input.currencyMatches ||
    input.eventMilli <= 0 ||
    input.eventMilli > refundable
  ) {
    return { action: 'apply', kind: 'none', reason: 'refund_amount_mismatch' };
  }
  if (input.paymentVoided) {
    return { action: 'apply', kind: 'none', reason: 'refund_payment_voided' };
  }
  if (input.deposited) {
    return { action: 'apply', kind: 'none', reason: 'refund_deposited' };
  }
  if (input.firstRefund && input.eventMilli === input.receivedMilli) {
    return { action: 'apply', kind: 'void', reason: null };
  }
  return { action: 'apply', kind: 'document', reason: null };
}
