import {
  BUDGET_ERRORS,
  assertSubdivisionChange,
  budgetPeriods,
  cellsToMonthlyLines,
  fiscalYearRange,
  parseBudgetAmount,
  rollUpLines,
  shiftMonth,
  splitEvenly,
} from './budgetMath';

const n = (values: bigint[]) => values.map((v) => Number(v));
const code = (fn: () => unknown): string | null => {
  try {
    fn();
  } catch (err) {
    return (err as { errorType?: string }).errorType ?? 'NO_CODE';
  }
  return null;
};

describe('budgetMath', () => {
  describe('splitEvenly (AR5 / Q3)', () => {
    it('splits to cents with the remainder in the last month', () => {
      expect(n(splitEvenly(100000n, 3))).toEqual([33330, 33330, 33340]);
    });
    it('splits a yearly amount over 12 months', () => {
      const parts = splitEvenly(1000000n, 12); // 1,000.00
      expect(n(parts.slice(0, 11))).toEqual(Array(11).fill(83330));
      expect(Number(parts[11])).toBe(83370);
      expect(parts.reduce((a, b) => a + b, 0n)).toBe(1000000n);
    });
    it('keeps the sign of negative amounts', () => {
      expect(n(splitEvenly(-100000n, 3))).toEqual([-33330, -33330, -33340]);
    });
    it('returns the amount itself for one month', () => {
      expect(n(splitEvenly(12340n, 1))).toEqual([12340]);
    });
    it('sums exactly to the input for awkward amounts', () => {
      [1n * 10n, 70n, 999990n, 123450n].forEach((amount) => {
        [1, 2, 3, 12].forEach((months) => {
          const parts = splitEvenly(amount, months);
          expect(parts.reduce((a, b) => a + b, 0n)).toBe(amount);
          parts.forEach((p) => expect(p % 10n).toBe(0n));
        });
      });
    });
  });

  describe('parseBudgetAmount', () => {
    it('parses numbers and decimal strings to cents-rounded milli', () => {
      expect(Number(parseBudgetAmount('1234.56'))).toBe(1234560);
      expect(Number(parseBudgetAmount(10.005))).toBe(10010);
      expect(Number(parseBudgetAmount(''))).toBe(0);
      expect(Number(parseBudgetAmount(null))).toBe(0);
    });
    it('rejects non-decimals and amounts beyond DECIMAL(13,3)', () => {
      expect(code(() => parseBudgetAmount('abc'))).toBe(
        BUDGET_ERRORS.BUDGET_AMOUNT_INVALID,
      );
      expect(code(() => parseBudgetAmount('10000000000'))).toBe(
        BUDGET_ERRORS.BUDGET_AMOUNT_INVALID,
      );
    });
  });

  describe('fiscal years and periods', () => {
    it('builds the fiscal year range from its start year and month', () => {
      expect(fiscalYearRange(2027, 1)).toEqual({
        from: '2027-01-01',
        to: '2027-12-31',
      });
      expect(fiscalYearRange(2026, 7)).toEqual({
        from: '2026-07-01',
        to: '2027-06-30',
      });
    });
    it('lists monthly, quarterly and yearly periods', () => {
      const months = budgetPeriods('2026-07-01', 'month');
      expect(months).toHaveLength(12);
      expect(months[0]).toEqual({
        key: '2026-07-01',
        label: 'Jul 2026',
        months: ['2026-07-01'],
      });
      const quarters = budgetPeriods('2026-07-01', 'quarter');
      expect(quarters.map((q) => q.key)).toEqual([
        '2026-07-01',
        '2026-10-01',
        '2027-01-01',
        '2027-04-01',
      ]);
      expect(quarters[1].months).toEqual([
        '2026-10-01',
        '2026-11-01',
        '2026-12-01',
      ]);
      expect(quarters[0].label).toBe('Jul - Sep 2026');
      const year = budgetPeriods('2027-01-01', 'year');
      expect(year).toHaveLength(1);
      expect(year[0].months).toHaveLength(12);
    });
    it('shifts months by whole years', () => {
      expect(shiftMonth('2026-02-01', 12)).toBe('2027-02-01');
      expect(shiftMonth('2026-11-01', 3)).toBe('2027-02-01');
    });
  });

  describe('cellsToMonthlyLines', () => {
    const periods = budgetPeriods('2027-01-01', 'quarter');
    it('splits a quarter cell over its months', () => {
      const lines = cellsToMonthlyLines(
        [{ accountId: 5, period: '2027-04-01', amount: '100' }],
        periods,
      );
      expect(lines.map((l) => [l.month, Number(l.amount)])).toEqual([
        ['2027-04-01', 33330],
        ['2027-05-01', 33330],
        ['2027-06-01', 33340],
      ]);
      expect(lines.every((l) => l.accountId === 5)).toBe(true);
    });
    it('rejects a period that is not in the budget', () => {
      expect(
        code(() =>
          cellsToMonthlyLines(
            [{ accountId: 5, period: '2027-02-01', amount: 1 }],
            periods,
          ),
        ),
      ).toBe(BUDGET_ERRORS.BUDGET_PERIOD_INVALID);
    });
    it('rejects the same cell twice', () => {
      expect(
        code(() =>
          cellsToMonthlyLines(
            [
              { accountId: 5, period: '2027-01-01', amount: 1 },
              { accountId: 5, period: '2027-01-01', amount: 2 },
            ],
            periods,
          ),
        ),
      ).toBe(BUDGET_ERRORS.BUDGET_CELL_DUPLICATE);
    });
  });

  describe('rollUpLines (AR5)', () => {
    it('sums every subdivision into one total per account and month', () => {
      const totals = rollUpLines([
        { accountId: 1, month: '2027-01-01', amount: 10000n },
        { accountId: 1, month: '2027-01-01', amount: 2500n },
        { accountId: 1, month: '2027-02-01', amount: 1000n },
        { accountId: 2, month: '2027-01-01', amount: -500n },
      ]);
      expect(
        totals.map((t) => [t.accountId, t.month, Number(t.amount)]),
      ).toEqual([
        [1, '2027-01-01', 12500],
        [1, '2027-02-01', 1000],
        [2, '2027-01-01', -500],
      ]);
    });
  });

  describe('assertSubdivisionChange', () => {
    it('allows a change while the budget has no lines', () => {
      expect(() =>
        assertSubdivisionChange('none', 'class', false),
      ).not.toThrow();
    });
    it('allows keeping the same subdivision', () => {
      expect(() =>
        assertSubdivisionChange('class', 'class', true),
      ).not.toThrow();
    });
    it('locks the subdivision once lines exist', () => {
      expect(code(() => assertSubdivisionChange('none', 'class', true))).toBe(
        BUDGET_ERRORS.BUDGET_SUBDIVISION_LOCKED,
      );
    });
  });
});
