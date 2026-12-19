import * as moment from 'moment-timezone';

/**
 * Evenbooks M7a accounting rules for online payments (see docs/evenbooks/design/m7-portal-payments.md).
 * Pure functions on integer thousandths; the services do the I/O.
 */

export const PAYMENT_ERRORS = {
  AMOUNT_INVALID: 'PORTAL_AMOUNT_INVALID',
  AMOUNT_EXCEEDS_BALANCE: 'PORTAL_AMOUNT_EXCEEDS_BALANCE',
  PARTIAL_NOT_ALLOWED: 'PORTAL_PARTIAL_NOT_ALLOWED',
  PAYMENTS_NOT_ENABLED: 'PAYMENTS_NOT_ENABLED',
  METHOD_NOT_OFFERED: 'PAYMENT_METHOD_NOT_OFFERED',
  INVOICE_NOT_PAYABLE: 'PORTAL_INVOICE_NOT_PAYABLE',
  CURRENCY_UNSUPPORTED: 'PORTAL_CURRENCY_UNSUPPORTED',
  PAY_RATE_LIMITED: 'PORTAL_PAY_RATE_LIMITED',
  DEPOSIT_ACCOUNT_INVALID: 'PAYMENTS_DEPOSIT_ACCOUNT_INVALID',
  INTENT_NOT_FOUND: 'PAYMENT_INTENT_NOT_FOUND',
  INVOICE_NOT_FOUND: 'PAYMENTS_INVOICE_NOT_FOUND',
  INVOICE_NOT_SENT: 'PAYMENTS_INVOICE_NOT_SENT',
  INVOICE_VOIDED: 'PAYMENTS_INVOICE_VOIDED',
  PROVIDER_NOT_FOUND: 'PAYMENT_PROVIDER_NOT_FOUND',
  CHECKOUT_NOT_OPEN: 'PAYMENT_CHECKOUT_NOT_OPEN',
} as const;

export class PaymentRuleError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

/** R2: 0 < amount <= open balance; with partial payments off, amount = open balance. */
export function validateIntentAmount(input: {
  amountMilli: number;
  balanceMilli: number;
  allowPartial: boolean;
}): void {
  const { amountMilli, balanceMilli, allowPartial } = input;
  if (!Number.isSafeInteger(amountMilli) || amountMilli <= 0) {
    throw new PaymentRuleError(PAYMENT_ERRORS.AMOUNT_INVALID);
  }
  if (amountMilli > balanceMilli) {
    throw new PaymentRuleError(PAYMENT_ERRORS.AMOUNT_EXCEEDS_BALANCE);
  }
  if (!allowPartial && amountMilli !== balanceMilli) {
    throw new PaymentRuleError(PAYMENT_ERRORS.PARTIAL_NOT_ALLOWED);
  }
}

export type ReviewReason =
  | 'overpaid'
  | 'amount_mismatch'
  | 'currency_mismatch'
  | 'invoice_voided';

export interface Settlement {
  /** Whether a Payment Received is created. */
  post: boolean;
  /** Applied to the invoice. */
  appliedMilli: number;
  /** Left on the payment as unapplied customer credit. applied + credit = received. */
  creditMilli: number;
  reasons: ReviewReason[];
}

/**
 * R3/R4: what a `payment.succeeded` event posts. The received amount is always posted in full
 * (Cr A/R the full amount); applied = min(received, balance now); the rest is customer credit.
 * A different currency never posts.
 */
export function allocateSettlement(input: {
  receivedMilli: number;
  balanceMilli: number;
  intentAmountMilli: number;
  currencyMatches: boolean;
  invoiceVoided: boolean;
}): Settlement {
  const reasons: ReviewReason[] = [];
  if (!input.currencyMatches) {
    return {
      post: false,
      appliedMilli: 0,
      creditMilli: 0,
      reasons: ['currency_mismatch'],
    };
  }
  const received = input.receivedMilli;
  if (!Number.isSafeInteger(received) || received <= 0) {
    return {
      post: false,
      appliedMilli: 0,
      creditMilli: 0,
      reasons: ['amount_mismatch'],
    };
  }
  if (received !== input.intentAmountMilli) reasons.push('amount_mismatch');
  if (input.invoiceVoided) {
    reasons.push('invoice_voided');
    return { post: true, appliedMilli: 0, creditMilli: received, reasons };
  }
  const balance = Math.max(0, input.balanceMilli);
  const applied = Math.min(received, balance);
  if (applied < received) reasons.push('overpaid');
  return {
    post: true,
    appliedMilli: applied,
    creditMilli: received - applied,
    reasons,
  };
}

/**
 * Dates a held event (one that waited for a suspended company) instead of `postingDate`: never on a
 * future day. Throws while the day it would post on, from `notBefore` on, has not come.
 */
export type HeldPostingDate = (
  paidAtIso: string,
  notBefore?: string,
) => Promise<{ date: string; originalDate: string | null }>;

/**
 * R8: the payment date is the provider's paid-at day in the organization's timezone. A day on or
 * before the closing date moves to the first open day, and the original day is returned for the note.
 */
export function postingDate(
  paidAtIso: string,
  timezone: string | null | undefined,
  closingDate: string | null,
): { date: string; originalDate: string | null } {
  const tz = timezone && moment.tz.zone(timezone) ? timezone : 'UTC';
  const day = moment.tz(paidAtIso, tz).format('YYYY-MM-DD');
  if (closingDate && day <= closingDate) {
    return {
      date: moment(closingDate, 'YYYY-MM-DD')
        .add(1, 'day')
        .format('YYYY-MM-DD'),
      originalDate: day,
    };
  }
  return { date: day, originalDate: null };
}
