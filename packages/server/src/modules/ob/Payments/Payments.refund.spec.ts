import {
  decideRefundEvent,
  REFUND_ERRORS,
  refundAmountMilli,
  validateRefundRequest,
} from './Payments.refund';

const err = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code ?? 'thrown';
  }
  return null;
};

const settled = {
  status: 'succeeded' as const,
  paymentReceivedId: 9,
  providerRef: 'tp_1',
  receivedAmount: '200.000',
};

describe('Evenbooks M7c: refund request (full only)', () => {
  it('accepts a settled online payment', () => {
    expect(err(() => validateRefundRequest(settled))).toBeNull();
  });

  it('refuses an intent that never posted a payment', () => {
    for (const status of [
      'created',
      'pending',
      'failed',
      'expired',
      'canceled',
    ] as const) {
      expect(err(() => validateRefundRequest({ ...settled, status }))).toBe(
        REFUND_ERRORS.NOT_REFUNDABLE,
      );
    }
    expect(
      err(() => validateRefundRequest({ ...settled, paymentReceivedId: null })),
    ).toBe(REFUND_ERRORS.NOT_REFUNDABLE);
    expect(
      err(() => validateRefundRequest({ ...settled, providerRef: null })),
    ).toBe(REFUND_ERRORS.NOT_REFUNDABLE);
  });

  it('refuses a second refund while one is running or done', () => {
    expect(
      err(() => validateRefundRequest({ ...settled, status: 'refunding' })),
    ).toBe(REFUND_ERRORS.IN_PROGRESS);
    expect(
      err(() => validateRefundRequest({ ...settled, status: 'refunded' })),
    ).toBe(REFUND_ERRORS.ALREADY_REFUNDED);
  });

  it('refunds the whole amount received, in milli-units (no floats)', () => {
    expect(refundAmountMilli({ receivedAmount: '200.000' })).toBe(200000);
    expect(refundAmountMilli({ receivedAmount: 0.1 + 0.2 })).toBe(300);
    expect(err(() => refundAmountMilli({ receivedAmount: '0' }))).toBe(
      REFUND_ERRORS.NOT_REFUNDABLE,
    );
    expect(err(() => refundAmountMilli({ receivedAmount: null }))).toBe(
      REFUND_ERRORS.NOT_REFUNDABLE,
    );
  });
});

describe('Evenbooks M7c R6: what a refund.succeeded event does', () => {
  const base = {
    status: 'refunding' as const,
    paymentReceivedId: 9,
    expectedMilli: 200000,
    eventMilli: 200000,
    currencyMatches: true,
    deposited: false,
    paymentVoided: false,
  };

  it('voids the Payment Received for a full refund of an undeposited payment', () => {
    expect(decideRefundEvent(base)).toEqual({ action: 'void', reason: null });
    // A refund the provider reports before our request finished (status still succeeded).
    expect(decideRefundEvent({ ...base, status: 'succeeded' })).toEqual({
      action: 'void',
      reason: null,
    });
  });

  it('flags, never voids, a payment already in a bank deposit (Q3, A5 guard)', () => {
    expect(decideRefundEvent({ ...base, deposited: true })).toEqual({
      action: 'flag',
      reason: 'refund_deposited',
    });
  });

  it('flags a partial or different-currency refund instead of voiding', () => {
    expect(decideRefundEvent({ ...base, eventMilli: 50000 })).toEqual({
      action: 'flag',
      reason: 'refund_amount_mismatch',
    });
    expect(decideRefundEvent({ ...base, currencyMatches: false })).toEqual({
      action: 'flag',
      reason: 'refund_amount_mismatch',
    });
  });

  it('flags a refund of a payment the user already voided by hand', () => {
    expect(decideRefundEvent({ ...base, paymentVoided: true })).toEqual({
      action: 'flag',
      reason: 'refund_payment_voided',
    });
  });

  it('ignores a repeat once refunded, and a refund for an intent with no payment', () => {
    expect(decideRefundEvent({ ...base, status: 'refunded' })).toEqual({
      action: 'ignore',
      reason: 'already refunded',
    });
    expect(
      decideRefundEvent({
        ...base,
        status: 'pending',
        paymentReceivedId: null,
      }),
    ).toEqual({ action: 'ignore', reason: 'no payment to refund' });
  });
});
