import {
  allocateSettlement,
  PAYMENT_ERRORS,
  PaymentRuleError,
  postingDate,
  validateIntentAmount,
} from './Payments.rules';

const err = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as PaymentRuleError).code;
  }
  return null;
};

describe('Evenbooks M7a R2: amount cap at intent', () => {
  it('accepts 0 < amount <= open balance when partial payments are on', () => {
    expect(() =>
      validateIntentAmount({
        amountMilli: 200000,
        balanceMilli: 500000,
        allowPartial: true,
      }),
    ).not.toThrow();
    expect(() =>
      validateIntentAmount({
        amountMilli: 500000,
        balanceMilli: 500000,
        allowPartial: true,
      }),
    ).not.toThrow();
  });

  it('rejects zero and negative amounts', () => {
    expect(
      err(() =>
        validateIntentAmount({
          amountMilli: 0,
          balanceMilli: 500000,
          allowPartial: true,
        }),
      ),
    ).toBe(PAYMENT_ERRORS.AMOUNT_INVALID);
    expect(
      err(() =>
        validateIntentAmount({
          amountMilli: -1,
          balanceMilli: 500000,
          allowPartial: true,
        }),
      ),
    ).toBe(PAYMENT_ERRORS.AMOUNT_INVALID);
  });

  it('rejects amounts above the open balance', () => {
    expect(
      err(() =>
        validateIntentAmount({
          amountMilli: 500010,
          balanceMilli: 500000,
          allowPartial: true,
        }),
      ),
    ).toBe(PAYMENT_ERRORS.AMOUNT_EXCEEDS_BALANCE);
  });

  it('requires the full balance when partial payments are off', () => {
    expect(
      err(() =>
        validateIntentAmount({
          amountMilli: 200000,
          balanceMilli: 500000,
          allowPartial: false,
        }),
      ),
    ).toBe(PAYMENT_ERRORS.PARTIAL_NOT_ALLOWED);
    expect(() =>
      validateIntentAmount({
        amountMilli: 500000,
        balanceMilli: 500000,
        allowPartial: false,
      }),
    ).not.toThrow();
  });
});

describe('Evenbooks M7a R3/R4: settlement allocation', () => {
  const base = {
    intentAmountMilli: 200000,
    currencyMatches: true,
    invoiceVoided: false,
  };

  it('applies the full amount when it fits the balance (balanced: applied + credit = received)', () => {
    const r = allocateSettlement({
      ...base,
      receivedMilli: 200000,
      balanceMilli: 500000,
    });
    expect(r).toEqual({
      post: true,
      appliedMilli: 200000,
      creditMilli: 0,
      reasons: [],
    });
  });

  it('R3: overpayment applies the balance and keeps the excess as customer credit, flagged', () => {
    const r = allocateSettlement({
      ...base,
      receivedMilli: 200000,
      balanceMilli: 50000,
    });
    expect(r.appliedMilli).toBe(50000);
    expect(r.creditMilli).toBe(150000);
    expect(r.appliedMilli + r.creditMilli).toBe(200000);
    expect(r.reasons).toEqual(['overpaid']);
  });

  it('R3: a fully paid invoice turns the whole amount into credit, flagged', () => {
    const r = allocateSettlement({
      ...base,
      receivedMilli: 200000,
      balanceMilli: 0,
    });
    expect(r).toMatchObject({
      post: true,
      appliedMilli: 0,
      creditMilli: 200000,
    });
    expect(r.reasons).toContain('overpaid');
  });

  it('R3: a voided invoice turns the whole amount into credit, flagged', () => {
    const r = allocateSettlement({
      ...base,
      invoiceVoided: true,
      receivedMilli: 200000,
      balanceMilli: 500000,
    });
    expect(r).toMatchObject({
      post: true,
      appliedMilli: 0,
      creditMilli: 200000,
    });
    expect(r.reasons).toContain('invoice_voided');
  });

  it('R4: a different amount posts what was received and flags the mismatch', () => {
    const r = allocateSettlement({
      ...base,
      receivedMilli: 150000,
      balanceMilli: 500000,
    });
    expect(r).toMatchObject({
      post: true,
      appliedMilli: 150000,
      creditMilli: 0,
    });
    expect(r.reasons).toEqual(['amount_mismatch']);
  });

  it('R4 + R3: a larger mismatched amount above the balance is both', () => {
    const r = allocateSettlement({
      ...base,
      receivedMilli: 600000,
      balanceMilli: 500000,
    });
    expect(r.appliedMilli).toBe(500000);
    expect(r.creditMilli).toBe(100000);
    expect(r.reasons).toEqual(['amount_mismatch', 'overpaid']);
  });

  it('R4: a different currency never posts', () => {
    const r = allocateSettlement({
      ...base,
      currencyMatches: false,
      receivedMilli: 200000,
      balanceMilli: 500000,
    });
    expect(r).toEqual({
      post: false,
      appliedMilli: 0,
      creditMilli: 0,
      reasons: ['currency_mismatch'],
    });
  });

  it('a non-positive received amount never posts', () => {
    const r = allocateSettlement({
      ...base,
      receivedMilli: 0,
      balanceMilli: 500000,
    });
    expect(r.post).toBe(false);
    expect(r.reasons).toContain('amount_mismatch');
  });
});

describe('Evenbooks M7a R8: posting date and closing date', () => {
  it('uses the paid-at day in the organization timezone', () => {
    // 2026-03-02 03:00 UTC is still March 1 in New York.
    expect(
      postingDate('2026-03-02T03:00:00Z', 'America/New_York', null),
    ).toEqual({ date: '2026-03-01', originalDate: null });
    expect(postingDate('2026-03-02T03:00:00Z', 'UTC', null)).toEqual({
      date: '2026-03-02',
      originalDate: null,
    });
  });

  it('moves a date on or before the closing date to the first open day', () => {
    expect(postingDate('2026-03-01T12:00:00Z', 'UTC', '2026-03-31')).toEqual({
      date: '2026-04-01',
      originalDate: '2026-03-01',
    });
    expect(postingDate('2026-03-31T12:00:00Z', 'UTC', '2026-03-31')).toEqual({
      date: '2026-04-01',
      originalDate: '2026-03-31',
    });
    expect(postingDate('2026-04-01T12:00:00Z', 'UTC', '2026-03-31')).toEqual({
      date: '2026-04-01',
      originalDate: null,
    });
  });

  it('falls back to UTC for an unknown timezone', () => {
    expect(postingDate('2026-03-02T03:00:00Z', 'Not/AZone', null).date).toBe(
      '2026-03-02',
    );
  });
});
