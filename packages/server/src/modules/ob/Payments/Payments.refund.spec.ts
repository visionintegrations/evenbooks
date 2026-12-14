import {
  decideRefundEvent,
  REFUND_ERRORS,
  refundAmountMilli,
  refundState,
  splitRefund,
  validateRefundAmount,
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

describe('Evenbooks M7d: refund amount', () => {
  it('defaults to the refundable balance', () => {
    expect(validateRefundAmount(undefined, 150000, 'USD')).toBe(150000);
    expect(validateRefundAmount(null, 150000, 'USD')).toBe(150000);
    expect(validateRefundAmount('', 150000, 'USD')).toBe(150000);
  });

  it('accepts a part of the balance, exact in milli-units', () => {
    expect(validateRefundAmount('50.00', 150000, 'USD')).toBe(50000);
    expect(validateRefundAmount('150', 150000, 'USD')).toBe(150000);
    expect(validateRefundAmount('0.01', 150000, 'USD')).toBe(10);
  });

  it('refuses zero, negative and malformed amounts', () => {
    for (const bad of ['0', '0.00', '-5', 'abc', '1e3', '12.3456']) {
      expect(err(() => validateRefundAmount(bad, 150000, 'USD'))).toBe(
        REFUND_ERRORS.AMOUNT_INVALID,
      );
    }
  });

  it('refuses digits finer than the currency allows (cents, JPY whole units)', () => {
    expect(err(() => validateRefundAmount('10.005', 150000, 'USD'))).toBe(
      REFUND_ERRORS.AMOUNT_INVALID,
    );
    expect(err(() => validateRefundAmount('10.5', 150000, 'JPY'))).toBe(
      REFUND_ERRORS.AMOUNT_INVALID,
    );
    expect(validateRefundAmount('100', 150000, 'JPY')).toBe(100000);
  });

  it('refuses more than the refundable balance', () => {
    expect(err(() => validateRefundAmount('150.01', 150000, 'USD'))).toBe(
      REFUND_ERRORS.EXCEEDS_BALANCE,
    );
  });

  it('refuses when nothing is left to refund', () => {
    expect(err(() => validateRefundAmount(undefined, 0, 'USD'))).toBe(
      REFUND_ERRORS.ALREADY_REFUNDED,
    );
  });
});

describe('Evenbooks M7d: credit first, then the invoice', () => {
  it('takes the customer credit before reopening the invoice', () => {
    expect(splitRefund(30000, 50000)).toEqual({
      creditMilli: 30000,
      appliedMilli: 0,
    });
    expect(splitRefund(80000, 50000)).toEqual({
      creditMilli: 50000,
      appliedMilli: 30000,
    });
  });

  it('reopens the invoice for the whole amount when there is no credit', () => {
    expect(splitRefund(50000, 0)).toEqual({
      creditMilli: 0,
      appliedMilli: 50000,
    });
    // Credit already used elsewhere (negative live credit) counts as none.
    expect(splitRefund(50000, -10)).toEqual({
      creditMilli: 0,
      appliedMilli: 50000,
    });
  });
});

describe('Evenbooks M7d: refund state', () => {
  it('derives none, partial and full from the amounts', () => {
    expect(refundState(200000, 0)).toBe('none');
    expect(refundState(200000, 50000)).toBe('partial');
    expect(refundState(200000, 200000)).toBe('full');
  });
});

describe('Evenbooks M7d (D6): what a refund.succeeded event does', () => {
  const base = {
    status: 'refunding' as const,
    paymentReceivedId: 9,
    receivedMilli: 200000,
    refundedMilli: 0,
    eventMilli: 200000,
    currencyMatches: true,
    deposited: false,
    paymentVoided: false,
    firstRefund: true,
    rowFinal: false,
  };

  it('voids the Payment Received for a first refund of the whole amount (M7c path)', () => {
    expect(decideRefundEvent(base)).toEqual({
      action: 'apply',
      kind: 'void',
      reason: null,
    });
    // Reported by the provider before our request finished (status still succeeded).
    expect(decideRefundEvent({ ...base, status: 'succeeded' })).toEqual({
      action: 'apply',
      kind: 'void',
      reason: null,
    });
  });

  it('posts a refund document for a partial refund', () => {
    expect(decideRefundEvent({ ...base, eventMilli: 50000 })).toEqual({
      action: 'apply',
      kind: 'document',
      reason: null,
    });
  });

  it('posts a document, not a void, for the rest after an earlier partial refund', () => {
    expect(
      decideRefundEvent({
        ...base,
        refundedMilli: 50000,
        eventMilli: 150000,
        firstRefund: false,
      }),
    ).toEqual({ action: 'apply', kind: 'document', reason: null });
  });

  it('posts nothing and flags a refund over the refundable balance or in another currency', () => {
    expect(
      decideRefundEvent({ ...base, refundedMilli: 50000, firstRefund: false }),
    ).toEqual({
      action: 'apply',
      kind: 'none',
      reason: 'refund_amount_mismatch',
    });
    expect(decideRefundEvent({ ...base, currencyMatches: false })).toEqual({
      action: 'apply',
      kind: 'none',
      reason: 'refund_amount_mismatch',
    });
    expect(decideRefundEvent({ ...base, eventMilli: 0 })).toEqual({
      action: 'apply',
      kind: 'none',
      reason: 'refund_amount_mismatch',
    });
  });

  it('posts nothing for a deposited payment, full or partial (Q3)', () => {
    for (const eventMilli of [200000, 50000]) {
      expect(
        decideRefundEvent({ ...base, eventMilli, deposited: true }),
      ).toEqual({ action: 'apply', kind: 'none', reason: 'refund_deposited' });
    }
  });

  it('posts nothing for a payment the user already voided by hand', () => {
    expect(decideRefundEvent({ ...base, paymentVoided: true })).toEqual({
      action: 'apply',
      kind: 'none',
      reason: 'refund_payment_voided',
    });
  });

  it('ignores a refund id already settled, a fully refunded intent, and an intent with no payment', () => {
    expect(decideRefundEvent({ ...base, rowFinal: true })).toEqual({
      action: 'ignore',
      reason: 'refund already settled',
    });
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
