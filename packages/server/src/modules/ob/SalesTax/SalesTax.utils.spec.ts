import {
  aggregateLiability,
  allocateCombined,
  boundedPeriods,
  MAX_LISTED_PERIODS,
  buildTaxPaymentEntries,
  isBalanced,
  listPeriods,
  periodFor,
  periodFromStart,
  reverseEntries,
  validateStartDate,
} from './SalesTax.utils';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType || e.code || e.message;
  }
  return null;
};

describe('C2 filing periods', () => {
  it('monthly period containing a date', () => {
    expect(periodFor('2026-01-01', 'monthly', '2026-03-17')).toEqual({
      periodStart: '2026-03-01',
      periodEnd: '2026-03-31',
    });
  });

  it('quarterly periods align to the start month', () => {
    expect(periodFor('2026-01-01', 'quarterly', '2026-05-02')).toEqual({
      periodStart: '2026-04-01',
      periodEnd: '2026-06-30',
    });
    // fiscal quarters starting February
    expect(periodFor('2025-02-01', 'quarterly', '2026-01-31')).toEqual({
      periodStart: '2025-11-01',
      periodEnd: '2026-01-31',
    });
  });

  it('annual period, leap year end', () => {
    expect(periodFor('2024-03-01', 'annual', '2025-02-28')).toEqual({
      periodStart: '2024-03-01',
      periodEnd: '2025-02-28',
    });
  });

  it('rejects a date before the first period', () => {
    expect(code(() => periodFor('2026-01-01', 'monthly', '2025-12-31'))).toBe(
      'TAX_PERIOD_INVALID',
    );
  });

  it('periodFromStart rejects a misaligned start', () => {
    expect(periodFromStart('2026-01-01', 'quarterly', '2026-04-01')).toEqual({
      periodStart: '2026-04-01',
      periodEnd: '2026-06-30',
    });
    expect(
      code(() => periodFromStart('2026-01-01', 'quarterly', '2026-05-01')),
    ).toBe('TAX_PERIOD_INVALID');
    expect(
      code(() => periodFromStart('2026-01-01', 'monthly', '2026-05-02')),
    ).toBe('TAX_PERIOD_INVALID');
  });

  it('start date must be the first of a month', () => {
    expect(code(() => validateStartDate('2026-01-15'))).toBe(
      'TAX_PERIOD_START_INVALID',
    );
    expect(validateStartDate('2026-01-01')).toBe('2026-01-01');
  });

  it('lists periods from start through the period containing toDate', () => {
    const periods = listPeriods('2026-01-01', 'quarterly', '2026-08-15');
    expect(periods.map((p) => p.periodStart)).toEqual([
      '2026-01-01',
      '2026-04-01',
      '2026-07-01',
    ]);
    const some = listPeriods(
      '2026-01-01',
      'monthly',
      '2026-06-30',
      '2026-04-10',
    );
    expect(some.map((p) => p.periodStart)).toEqual([
      '2026-04-01',
      '2026-05-01',
      '2026-06-01',
    ]);
    expect(listPeriods('2026-01-01', 'monthly', '2025-06-01')).toEqual([]);
  });
});

describe('C2 combined rate allocation', () => {
  const comps = [
    { taxRateId: 1, rate: 6.25 },
    { taxRateId: 2, rate: 1.5 },
  ];

  it('splits in proportion to component rates', () => {
    expect(allocateCombined(77500, comps)).toEqual({ 1: 62500, 2: 15000 });
  });

  it('always sums to the whole, rounding to the cent', () => {
    const three = [
      { taxRateId: 1, rate: 1 },
      { taxRateId: 2, rate: 1 },
      { taxRateId: 3, rate: 1 },
    ];
    const out = allocateCombined(100000, three); // 100.00 / 3
    expect(Object.values(out).reduce((a, b) => a + b, 0)).toBe(100000);
    expect(Object.values(out).every((v) => v % 10 === 0)).toBe(true);
    expect(out).toEqual({ 1: 33340, 2: 33330, 3: 33330 });
  });

  it('keeps a sub-cent residual on the largest component', () => {
    const out = allocateCombined(10005, comps);
    expect(out[1] + out[2]).toBe(10005);
    expect(out[1] % 10).toBe(5);
  });

  it('handles negative (credit note) amounts symmetrically', () => {
    expect(allocateCombined(-77500, comps)).toEqual({ 1: -62500, 2: -15000 });
  });

  it('zero rates fall back to equal shares', () => {
    const out = allocateCombined(1000, [
      { taxRateId: 1, rate: 0 },
      { taxRateId: 2, rate: 0 },
    ]);
    expect(out).toEqual({ 1: 500, 2: 500 });
  });
});

describe('C2 tax payment journal', () => {
  const doc = {
    id: 9,
    date: '2026-12-01',
    currencyCode: 'USD',
    referenceNo: 'TP-1',
    userId: 1,
  };

  it('payment: Dr Sales Tax Payable / Cr bank', () => {
    const e = buildTaxPaymentEntries(
      { ...doc, type: 'payment', amount: 62.5, bankAccountId: 10 },
      5,
      { 5: 'credit', 10: 'debit' },
    );
    expect(e).toHaveLength(2);
    expect(e[0]).toMatchObject({ accountId: 5, debit: 62.5, credit: 0 });
    expect(e[1]).toMatchObject({ accountId: 10, debit: 0, credit: 62.5 });
    expect(e[0].transactionType).toBe('ObTaxPayment');
    expect(isBalanced(e)).toBe(true);
  });

  it('adjustment decreasing owed: Dr Sales Tax Payable / Cr adjustment account', () => {
    const e = buildTaxPaymentEntries(
      { ...doc, type: 'adjustment', amount: -1, accountId: 20 },
      5,
      {},
    );
    expect(e[0]).toMatchObject({ accountId: 5, debit: 1, credit: 0 });
    expect(e[1]).toMatchObject({ accountId: 20, debit: 0, credit: 1 });
    expect(e[0].transactionType).toBe('ObTaxAdjustment');
  });

  it('adjustment increasing owed: Dr adjustment account / Cr Sales Tax Payable', () => {
    const e = buildTaxPaymentEntries(
      { ...doc, type: 'adjustment', amount: 5, accountId: 21 },
      5,
      {},
    );
    expect(e[0]).toMatchObject({ accountId: 5, debit: 0, credit: 5 });
    expect(e[1]).toMatchObject({ accountId: 21, debit: 5, credit: 0 });
    expect(isBalanced(e)).toBe(true);
  });

  it('rejects zero or a non-positive payment', () => {
    expect(
      code(() =>
        buildTaxPaymentEntries(
          { ...doc, type: 'payment', amount: 0, bankAccountId: 10 },
          5,
          {},
        ),
      ),
    ).toBe('TAX_PAYMENT_AMOUNT_INVALID');
    expect(
      code(() =>
        buildTaxPaymentEntries(
          { ...doc, type: 'payment', amount: -3, bankAccountId: 10 },
          5,
          {},
        ),
      ),
    ).toBe('TAX_PAYMENT_AMOUNT_INVALID');
  });

  it('void reverses every row with note Voided', () => {
    const e = buildTaxPaymentEntries(
      { ...doc, type: 'payment', amount: 62.5, bankAccountId: 10 },
      5,
      {},
    );
    const r = reverseEntries(e);
    expect(r[0]).toMatchObject({ accountId: 5, debit: 0, credit: 62.5 });
    expect(r[1]).toMatchObject({ accountId: 10, debit: 62.5, credit: 0 });
    expect(r.every((x) => x.note === 'Voided')).toBe(true);
    expect(isBalanced([...e, ...r])).toBe(true);
  });
});

describe('C2 liability aggregation', () => {
  const input = {
    agencies: [
      { id: 1, name: 'State Revenue Dept (example)' },
      { id: 2, name: 'County Tax Office (example)' },
    ],
    rates: {
      10: { name: 'State', rate: 6.25 },
      11: { name: 'County', rate: 1.5 },
      12: { name: 'Springfield', rate: 7.75 },
      13: { name: 'Orphan', rate: 2 },
    },
    rateAgency: { 10: 1, 11: 2 },
    components: {
      12: [
        { taxRateId: 10, rate: 6.25 },
        { taxRateId: 11, rate: 1.5 },
      ],
    },
    glRows: [
      { taxRateId: 12, credit: 77.5, debit: 0 },
      { taxRateId: 10, credit: 12.5, debit: 0 },
      { taxRateId: 13, credit: 4, debit: 0 },
      { taxRateId: null, credit: 0, debit: 2 },
    ],
    docs: [
      { agencyId: 1, type: 'payment', amount: 62.5 },
      { agencyId: 2, type: 'adjustment', amount: -1 },
      { agencyId: 2, type: 'adjustment', amount: 5 },
    ],
  };

  it('attributes collected tax to agencies through combined components', () => {
    const r = aggregateLiability(input as any);
    const state = r.agencies.find((a) => a.agencyId === 1)!;
    const county = r.agencies.find((a) => a.agencyId === 2)!;
    expect(state).toMatchObject({
      collected: 75,
      adjusted: 0,
      paid: 62.5,
      owed: 12.5,
    });
    expect(county).toMatchObject({
      collected: 15,
      adjusted: 4,
      paid: 0,
      owed: 19,
    });
    expect(state.rates.find((x) => x.taxRateId === 10)!.collected).toBe(75);
  });

  it('keeps unassigned rates and untagged rows in their own bucket', () => {
    const r = aggregateLiability(input as any);
    expect(r.unassigned).toMatchObject({ collected: 4, other: -2, owed: 2 });
  });

  it('totals owed = net of every tax-payable row and document', () => {
    const r = aggregateLiability(input as any);
    // GL: 77.5 + 12.5 + 4 - 2 = 92; docs: -62.5 - 1 + 5 = -58.5
    expect(r.totals).toEqual({
      collected: 94,
      adjusted: 4,
      paid: 62.5,
      owed: 33.5,
    });
    expect(r.totals.owed).toBe(
      r.agencies.reduce((a, x) => a + x.owed, 0) + r.unassigned.owed,
    );
  });

  it('filters to one agency', () => {
    const r = aggregateLiability({ ...(input as any), agencyId: 2 });
    expect(r.agencies.map((a) => a.agencyId)).toEqual([2]);
  });
});

describe('C2 filing period listing is bounded', () => {
  it('rejects an agency start date before 2000-01-01', () => {
    expect(code(() => validateStartDate('1999-12-01'))).toBe(
      'TAX_PERIOD_START_INVALID',
    );
    expect(code(() => validateStartDate('0001-01-01'))).toBe(
      'TAX_PERIOD_START_INVALID',
    );
    expect(validateStartDate('2000-01-01')).toBe('2000-01-01');
  });

  it('clamps toDate to today plus one filing period', () => {
    const { periods, truncated } = boundedPeriods('2026-01-01', 'quarterly', {
      toDate: '9999-12-31',
      today: '2026-05-10',
    });
    // Today is in Q2; one period ahead is Q3; nothing later.
    expect(periods.map((p) => p.periodStart)).toEqual([
      '2026-01-01',
      '2026-04-01',
      '2026-07-01',
    ]);
    expect(truncated).toBe(false);
  });

  it('defaults toDate to today', () => {
    const { periods } = boundedPeriods('2026-01-01', 'monthly', {
      today: '2026-03-17',
    });
    expect(periods.map((p) => p.periodStart)).toEqual([
      '2026-01-01',
      '2026-02-01',
      '2026-03-01',
    ]);
  });

  it(`keeps only the most recent ${MAX_LISTED_PERIODS} periods and flags the truncation`, () => {
    const { periods, truncated } = boundedPeriods('2000-01-01', 'monthly', {
      fromDate: '1000-01-01',
      toDate: '9999-12-31',
      today: '2026-12-13',
    });
    expect(MAX_LISTED_PERIODS).toBe(120);
    expect(periods).toHaveLength(MAX_LISTED_PERIODS);
    expect(periods[periods.length - 1].periodStart).toBe('2027-01-01');
    expect(periods[0].periodStart).toBe('2017-02-01');
    expect(truncated).toBe(true);
  });

  it('honours fromDate within the cap', () => {
    const { periods, truncated } = boundedPeriods('2020-01-01', 'annual', {
      fromDate: '2024-06-01',
      toDate: '2025-01-01',
      today: '2026-12-13',
    });
    expect(periods.map((p) => p.periodStart)).toEqual([
      '2024-01-01',
      '2025-01-01',
    ]);
    expect(truncated).toBe(false);
  });
});
