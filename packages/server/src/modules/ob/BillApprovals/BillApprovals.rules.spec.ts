import {
  assertApprovalAmount,
  authorizes,
  baseMilli,
  BillApprovalSettings,
  BillScope,
  matchesPending,
  canOpen,
  editDecision,
  isSelfApproval,
  milliToDecimal,
  needsApproval,
  normalizeThreshold,
  thresholdMilli,
  toMilli,
} from './BillApprovals.rules';

const on: BillApprovalSettings = {
  enabled: true,
  threshold: '1000.00',
  allowSelfApproval: false,
};
const off: BillApprovalSettings = { ...on, enabled: false };

describe('Evenbooks M7.4b bill approval rules', () => {
  describe('money in thousandths', () => {
    it('parses decimal strings exactly and rounds numbers', () => {
      expect(toMilli('1000.00')).toBe(1_000_000);
      expect(toMilli('0.1')).toBe(100);
      expect(toMilli('12.3456')).toBe(12_346);
      expect(toMilli(0.1 + 0.2)).toBe(300);
      expect(toMilli(null)).toBe(0);
      expect(milliToDecimal(1_234_500)).toBe('1234.500');
    });

    it('converts a foreign-currency total to base currency', () => {
      expect(baseMilli('800.00', 1.25)).toBe(1_000_000);
      expect(baseMilli(800, undefined)).toBe(800_000);
    });

    it('normalizes the threshold and rejects bad values', () => {
      expect(normalizeThreshold('1000')).toBe('1000.00');
      expect(normalizeThreshold(250.5)).toBe('250.50');
      expect(() => normalizeThreshold('-1')).toThrow();
      expect(() => normalizeThreshold('1.234')).toThrow();
      expect(() => normalizeThreshold('abc')).toThrow();
    });
  });

  describe('threshold edges', () => {
    it('needs approval at exactly the threshold, not one cent below', () => {
      expect(needsApproval(on, toMilli('1000.00'))).toBe(true);
      expect(needsApproval(on, toMilli('999.99'))).toBe(false);
      expect(needsApproval(off, toMilli('5000'))).toBe(false);
    });

    it('uses the base-currency amount (FX)', () => {
      // 900 EUR at 1.2 = 1,080 base: over the threshold although 900 < 1,000.
      expect(needsApproval(on, baseMilli('900', 1.2))).toBe(true);
      expect(needsApproval(on, baseMilli('900', 1.1))).toBe(false);
    });
  });

  const scope = (total: string, over: Partial<BillScope> = {}): BillScope => ({
    totalMilli: toMilli(total),
    baseTotalMilli: toMilli(total),
    vendorId: 3,
    currencyCode: 'USD',
    ...over,
  });
  const row = (
    status: any,
    base: string,
    over: Record<string, unknown> = {},
  ) => ({
    status,
    amount: base,
    baseAmount: base,
    vendorId: 3,
    currencyCode: 'USD',
    ...over,
  });

  describe('opening', () => {
    it('refuses without an approval, allows with approved base >= base total', () => {
      expect(canOpen(on, scope('2500'))).toBe(false);
      expect(
        canOpen(on, { ...scope('2500'), latest: row('pending', '2500') }),
      ).toBe(false);
      expect(
        canOpen(on, { ...scope('2500'), latest: row('approved', '2500.000') }),
      ).toBe(true);
      expect(
        canOpen(on, { ...scope('2500'), latest: row('approved', '2499.99') }),
      ).toBe(false);
    });

    it('binds the approval to vendor, currency and the BASE amount', () => {
      const approved = row('approved', '1200');
      expect(authorizes(approved, scope('1200', { vendorId: 4 }))).toBe(false);
      expect(authorizes(approved, scope('1200', { currencyCode: 'EUR' }))).toBe(
        false,
      );
      // Same foreign total (1,000 EUR) but a higher rate: base 1,300 > approved base 1,200.
      expect(
        authorizes(
          row('approved', '1000', { baseAmount: '1200', currencyCode: 'EUR' }),
          scope('1000', {
            baseTotalMilli: toMilli('1300'),
            currencyCode: 'EUR',
          }),
        ),
      ).toBe(false);
    });

    it('a bypass (imported bill) authorizes, a rejection or withdrawal does not', () => {
      expect(authorizes(row('bypassed', '2500'), scope('2500'))).toBe(true);
      expect(authorizes(row('rejected', '2500'), scope('2500'))).toBe(false);
      expect(authorizes(row('withdrawn', '9999'), scope('2500'))).toBe(false);
    });

    it('below the threshold or approvals off: opens as today', () => {
      expect(canOpen(on, scope('400'))).toBe(true);
      expect(canOpen(off, scope('2500'))).toBe(true);
    });

    it('approve requires the pending row to match the bill exactly', () => {
      const pending = row('pending', '2500');
      expect(matchesPending(pending, scope('2500'))).toBe(true);
      expect(matchesPending(pending, scope('2600'))).toBe(false);
      expect(matchesPending(pending, scope('2500', { vendorId: 9 }))).toBe(
        false,
      );
      expect(
        matchesPending(pending, scope('2500', { currencyCode: 'CAD' })),
      ).toBe(false);
      expect(
        matchesPending(
          pending,
          scope('2500', { baseTotalMilli: toMilli('2700') }),
        ),
      ).toBe(false);
    });
  });

  describe('editing', () => {
    const base = {
      oldOpen: true,
      newOpen: true,
      old: scope('1500'),
      next: scope('1800'),
      latest: row('approved', '1500'),
      actorMayApprove: false,
    };

    it('editing an approved open bill above its approved base amount needs re-approval', () => {
      expect(editDecision(on, base)).toBe('require');
      expect(editDecision(on, { ...base, actorMayApprove: true })).toBe(
        'auto-approve',
      );
    });

    it('changing vendor or currency needs re-approval even at the same amount', () => {
      expect(
        editDecision(on, { ...base, next: scope('1500', { vendorId: 8 }) }),
      ).toBe('require');
      expect(
        editDecision(on, {
          ...base,
          next: scope('1500', { currencyCode: 'EUR' }),
        }),
      ).toBe('require');
    });

    it('editing within the approved amount or below the threshold is allowed', () => {
      expect(editDecision(on, { ...base, next: scope('1400') })).toBe('allow');
      expect(
        editDecision(on, { ...base, next: scope('900', { vendorId: 8 }) }),
      ).toBe('allow');
    });

    it('an open bill posted before approvals were on is authorized for its old scope', () => {
      expect(editDecision(on, { ...base, latest: null })).toBe('require');
      expect(
        editDecision(on, { ...base, latest: null, next: scope('1500') }),
      ).toBe('allow');
    });

    it('draft edits are free; draft to open follows the open rule', () => {
      const draft = { ...base, oldOpen: false, newOpen: false, latest: null };
      expect(editDecision(on, draft)).toBe('allow');
      expect(editDecision(on, { ...draft, newOpen: true })).toBe('require');
      expect(
        editDecision(on, {
          ...draft,
          newOpen: true,
          latest: row('approved', '1800'),
        }),
      ).toBe('allow');
    });
  });

  it('self-approval covers the person who entered or submitted the bill', () => {
    expect(isSelfApproval(5, 5, 7)).toBe(true);
    expect(isSelfApproval(7, 5, 7)).toBe(true);
    expect(isSelfApproval(9, 5, 7)).toBe(false);
    expect(isSelfApproval(null, 5, 7)).toBe(false);
  });

  it('self-approval also covers the original creator (bill later edited by someone else)', () => {
    expect(isSelfApproval(4, 5, 7, 4)).toBe(true);
    expect(isSelfApproval(9, 5, 7, 4)).toBe(false);
    expect(isSelfApproval(9, 5, 7, null)).toBe(false);
  });

  describe('a client-supplied exchange rate cannot shrink a bill under the threshold', () => {
    // 1,000,000 EUR entered at a rate of 0.0001 = 100 base.
    const tiny = scope('1000000', {
      currencyCode: 'EUR',
      baseTotalMilli: toMilli('100'),
    });

    it('measures the threshold on the larger of the base and bill-currency totals', () => {
      expect(thresholdMilli(tiny)).toBe(toMilli('1000000'));
      expect(
        thresholdMilli(scope('900', { baseTotalMilli: toMilli('1080') })),
      ).toBe(toMilli('1080'));
      expect(canOpen(on, tiny)).toBe(false);
      expect(
        editDecision(on, {
          oldOpen: false,
          newOpen: true,
          old: tiny,
          next: tiny,
          latest: null,
          actorMayApprove: false,
        }),
      ).toBe('require');
    });

    it('an approval also binds the bill-currency total: a larger amount at a smaller rate is not covered', () => {
      const approved = row('approved', '1100', {
        amount: '1000',
        currencyCode: 'EUR',
      });
      expect(authorizes(approved, tiny)).toBe(false);
      expect(
        editDecision(on, {
          oldOpen: true,
          newOpen: true,
          old: scope('1000', {
            currencyCode: 'EUR',
            baseTotalMilli: toMilli('1100'),
          }),
          next: tiny,
          latest: approved,
          actorMayApprove: false,
        }),
      ).toBe('require');
      // Within both approved amounts: still covered.
      expect(
        authorizes(
          approved,
          scope('1000', {
            currencyCode: 'EUR',
            baseTotalMilli: toMilli('1050'),
          }),
        ),
      ).toBe(true);
    });
  });

  it('assertApprovalAmount refuses non-finite or beyond-DECIMAL(13,3) totals', () => {
    const code = (fn: () => void) => {
      try {
        fn();
        return null;
      } catch (e) {
        return (e as { errorType?: string }).errorType;
      }
    };
    expect(code(() => assertApprovalAmount(9_999_999_999_999, 1))).toBeNull();
    expect(code(() => assertApprovalAmount(10_000_000_000_000, 1))).toBe(
      'BILL_APPROVAL_AMOUNT_INVALID',
    );
    expect(code(() => assertApprovalAmount(1, Number.NaN))).toBe(
      'BILL_APPROVAL_AMOUNT_INVALID',
    );
    expect(
      code(() =>
        assertApprovalAmount(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
      ),
    ).toBe('BILL_APPROVAL_AMOUNT_INVALID');
  });
});
