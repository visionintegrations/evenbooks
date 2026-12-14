import { describe, expect, it } from 'vitest';
import { addDaysUtc, fiscalPresets, fiscalYearContaining, previousFiscalYear } from './fiscal-year';

describe('fiscal-year', () => {
  it('January is the calendar year', () => {
    expect(fiscalYearContaining('2026-12-13', 1)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });

  it('April straddles two calendar years', () => {
    expect(fiscalYearContaining('2026-03-31', 4)).toEqual({ from: '2025-04-01', to: '2026-03-31' });
    expect(fiscalYearContaining('2026-04-01', 4)).toEqual({ from: '2026-04-01', to: '2027-03-31' });
    expect(previousFiscalYear('2026-12-13', 4)).toEqual({ from: '2025-04-01', to: '2026-03-31' });
  });

  it('March start ends on the last day of February, leap years included', () => {
    expect(fiscalYearContaining('2027-06-01', 3).to).toBe('2028-02-29');
    expect(fiscalYearContaining('2026-06-01', 3).to).toBe('2027-02-28');
  });

  it('every start month gives contiguous years', () => {
    for (let m = 1; m <= 12; m++) {
      const fy = fiscalYearContaining('2026-07-15', m);
      expect(fiscalYearContaining(addDaysUtc(fy.to, 1), m).from).toBe(addDaysUtc(fy.to, 1));
    }
  });

  it('invalid start months fall back to January', () => {
    expect(fiscalYearContaining('2026-07-15', 0)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });

  it('presets', () => {
    expect(fiscalPresets('2026-12-13', 7)).toEqual([
      { value: 'this_fiscal_year', label: 'This fiscal year', from: '2026-07-01', to: '2027-06-30' },
      {
        value: 'this_fiscal_year_td',
        label: 'This fiscal year-to-date',
        from: '2026-07-01',
        to: '2026-12-13',
      },
      { value: 'last_fiscal_year', label: 'Last fiscal year', from: '2025-07-01', to: '2026-06-30' },
    ]);
  });
});
