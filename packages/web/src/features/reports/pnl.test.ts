import { describe, expect, it } from 'vitest';
import { PNL_SECTIONS } from '@/mocks/fixtures/profit-and-loss';
import { computePnl, DEFAULT_OPTIONS, formatReportAmount, percentChange, percentOf } from './pnl';

describe('Profit and Loss', () => {
  const t = computePnl(PNL_SECTIONS);

  it('rolls up sub-accounts and computes the standard subtotals', () => {
    expect(t.income.current).toBe(2_184_000 + 1_146_240 + 612_500 + 842_900 + 133_000 - 42_500);
    expect(t.grossProfit.current).toBe(t.income.current - t.cogs.current);
    expect(t.netOperatingIncome.current).toBe(t.grossProfit.current - t.expenses.current);
    expect(t.netIncome.current).toBe(
      t.netOperatingIncome.current + t.otherIncome.current - t.otherExpenses.current,
    );
  });

  it('formats with the Customize number options', () => {
    expect(formatReportAmount(-42_500, { ...DEFAULT_OPTIONS, negative: 'parens' })).toBe('(425.00)');
    expect(formatReportAmount(0, { ...DEFAULT_OPTIONS, exceptZero: true })).toBe('');
    expect(formatReportAmount(4_876_140, { ...DEFAULT_OPTIONS, withoutCents: true })).toBe('48,761');
  });

  it('computes % change and % of income', () => {
    expect(percentChange({ current: 110, previous: 100 })).toBe('10.00%');
    expect(percentChange({ current: 5, previous: 0 })).toBe('—');
    expect(percentOf(25, 100)).toBe('25.00%');
  });
});

describe('withFiscalPresets', () => {
  it('puts fiscal presets after their calendar counterparts', async () => {
    const { PERIODS, withFiscalPresets } = await import('./pnl');
    const { fiscalPresets } = await import('@/lib/fiscal-year');
    const values = withFiscalPresets(PERIODS, fiscalPresets('2026-12-13', 4)).map((p) => p.value);
    expect(values.slice(values.indexOf('this_year_td'), values.indexOf('this_year_td') + 3)).toEqual([
      'this_year_td',
      'this_fiscal_year',
      'this_fiscal_year_td',
    ]);
    expect(values[values.indexOf('last_year') + 1]).toBe('last_fiscal_year');
  });
});
