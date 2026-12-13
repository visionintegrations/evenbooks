import {
  buildLineProgress,
  computeProgressAmounts,
  deriveEstimateStatus,
  ERRORS,
  generateAcceptanceToken,
  isFullyInvoiced,
  lineBase,
  prorateDocumentAmount,
  ProgressRuleError,
} from './Estimates.utils';

const lines = [
  { index: 1, quantity: 10, rate: 100 },
  { index: 2, quantity: 1, rate: 500 },
];

const errorOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof ProgressRuleError ? e.errorType : String(e);
  }
  return undefined;
};

describe('deriveEstimateStatus', () => {
  it('is pending by default', () => {
    expect(deriveEstimateStatus({})).toBe('pending');
  });
  it('orders converted > closed > rejected > accepted', () => {
    const all = {
      approvedAt: 'x',
      rejectedAt: 'x',
      closedAt: 'x',
      convertedToInvoiceAt: 'x',
    };
    expect(deriveEstimateStatus(all)).toBe('converted');
    expect(deriveEstimateStatus({ ...all, convertedToInvoiceAt: null })).toBe(
      'closed',
    );
    expect(deriveEstimateStatus({ approvedAt: 'x', rejectedAt: 'x' })).toBe(
      'rejected',
    );
    expect(deriveEstimateStatus({ approvedAt: 'x' })).toBe('accepted');
  });
});

describe('lineBase', () => {
  it('subtracts amount and percentage line discounts', () => {
    expect(lineBase({ index: 1, quantity: 2, rate: 50 })).toBe(100);
    expect(
      lineBase({
        index: 1,
        quantity: 2,
        rate: 50,
        discount: 10,
        discountType: 'percentage',
      }),
    ).toBe(90);
    expect(
      lineBase({
        index: 1,
        quantity: 2,
        rate: 50,
        discount: 15,
        discountType: 'amount',
      }),
    ).toBe(85);
  });
});

describe('computeProgressAmounts', () => {
  it('invoices a percentage of every line', () => {
    const p = buildLineProgress(lines, new Map());
    const out = computeProgressAmounts(p, {
      mode: 'percentage',
      percentage: 40,
    });
    expect([...out]).toEqual([
      [1, 400],
      [2, 200],
    ]);
  });

  it('runs 40% -> lines -> remaining to exactly the estimate total', () => {
    const invoiced = new Map<number, number>();
    const add = (m: Map<number, number>) =>
      m.forEach((v, k) => invoiced.set(k, (invoiced.get(k) || 0) + v));

    add(
      computeProgressAmounts(buildLineProgress(lines, invoiced), {
        mode: 'percentage',
        percentage: 40,
      }),
    );
    add(
      computeProgressAmounts(buildLineProgress(lines, invoiced), {
        mode: 'lines',
        lines: [{ estimateEntryIndex: 1, amount: 600 }],
      }),
    );
    const last = computeProgressAmounts(buildLineProgress(lines, invoiced), {
      mode: 'remaining',
    });
    expect([...last]).toEqual([[2, 300]]);
    expect(isFullyInvoiced(buildLineProgress(lines, invoiced), last)).toBe(
      true,
    );
  });

  it('rejects over-invoicing a line', () => {
    const p = buildLineProgress(lines, new Map([[1, 900]]));
    expect(
      errorOf(() =>
        computeProgressAmounts(p, {
          mode: 'lines',
          lines: [{ estimateEntryIndex: 1, amount: 100.01 }],
        }),
      ),
    ).toBe(ERRORS.PROGRESS_INVOICE_EXCEEDS_REMAINING);
    expect(
      errorOf(() =>
        computeProgressAmounts(p, { mode: 'percentage', percentage: 50 }),
      ),
    ).toBe(ERRORS.PROGRESS_INVOICE_EXCEEDS_REMAINING);
  });

  it('snaps a percentage share to the remainder within a cent', () => {
    const odd = [{ index: 1, quantity: 1, rate: 100 }];
    const invoiced = new Map([[1, 66.66]]);
    const out = computeProgressAmounts(buildLineProgress(odd, invoiced), {
      mode: 'percentage',
      percentage: 33.33,
    });
    expect(out.get(1)).toBe(33.34);
  });

  it('rejects unknown lines, bad percentages and empty requests', () => {
    const p = buildLineProgress(lines, new Map());
    expect(
      errorOf(() =>
        computeProgressAmounts(p, {
          mode: 'lines',
          lines: [{ estimateEntryIndex: 9, amount: 1 }],
        }),
      ),
    ).toBe(ERRORS.PROGRESS_INVOICE_LINE_NOT_FOUND);
    expect(
      errorOf(() =>
        computeProgressAmounts(p, { mode: 'percentage', percentage: 0 }),
      ),
    ).toBe(ERRORS.PROGRESS_INVOICE_INVALID_PERCENTAGE);
    expect(
      errorOf(() =>
        computeProgressAmounts(p, { mode: 'percentage', percentage: 101 }),
      ),
    ).toBe(ERRORS.PROGRESS_INVOICE_INVALID_PERCENTAGE);
    expect(
      errorOf(() => computeProgressAmounts(p, { mode: 'lines', lines: [] })),
    ).toBe(ERRORS.PROGRESS_INVOICE_NOTHING_TO_INVOICE);
    const done = buildLineProgress(
      lines,
      new Map([
        [1, 1000],
        [2, 500],
      ]),
    );
    expect(
      errorOf(() => computeProgressAmounts(done, { mode: 'remaining' })),
    ).toBe(ERRORS.PROGRESS_INVOICE_NOTHING_TO_INVOICE);
  });
});

describe('prorateDocumentAmount', () => {
  it('prorates by the invoiced share and gives the remainder to the last invoice', () => {
    const first = prorateDocumentAmount(100, 0, 600, 1500, false);
    expect(first).toBe(40);
    const second = prorateDocumentAmount(100, 40, 500, 1500, false);
    expect(second).toBe(33.33);
    const last = prorateDocumentAmount(100, 73.33, 400, 1500, true);
    expect(last).toBe(26.67);
    expect(first + second + last).toBeCloseTo(100, 6);
  });
  it('is zero when the estimate has no amount', () => {
    expect(prorateDocumentAmount(0, 0, 10, 10, true)).toBe(0);
  });
});

describe('generateAcceptanceToken', () => {
  it('is a 43-char url-safe token and unique', () => {
    const a = generateAcceptanceToken();
    const b = generateAcceptanceToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });
});
