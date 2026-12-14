import { describe, expect, it } from 'vitest';
import { fiscalPresets } from '@/lib/fiscal-year';
import { PERIOD_PRESETS, periodRange, previousPeriod } from './periods';

const TODAY = '2026-12-13'; // a Sunday

describe('report period presets', () => {
  it('computes calendar presets from today', () => {
    expect(periodRange('this_month', TODAY, 1)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(periodRange('last_month', TODAY, 1)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(periodRange('this_quarter', TODAY, 1)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(periodRange('last_quarter', TODAY, 1)).toEqual({ from: '2026-07-01', to: '2026-09-30' });
    expect(periodRange('this_year_td', TODAY, 1)).toEqual({ from: '2026-01-01', to: TODAY });
    expect(periodRange('this_year_to_last_month', TODAY, 1)).toEqual({
      from: '2026-01-01',
      to: '2026-11-30',
    });
    expect(periodRange('last_year', TODAY, 1)).toEqual({ from: '2025-01-01', to: '2025-12-31' });
    expect(periodRange('next_month', TODAY, 1)).toEqual({ from: '2027-01-01', to: '2027-01-31' });
  });

  it('weeks start on Sunday', () => {
    expect(periodRange('this_week', TODAY, 1)).toEqual({ from: '2026-12-13', to: '2026-12-19' });
    expect(periodRange('last_week', '2026-12-16', 1)).toEqual({ from: '2026-12-06', to: '2026-12-12' });
  });

  it('rolling and open-ended presets', () => {
    expect(periodRange('last_30_days', TODAY, 1)).toEqual({ from: '2026-11-14', to: TODAY });
    expect(periodRange('since_30_days', TODAY, 1)).toEqual({ from: '2026-11-13', to: '' });
    expect(periodRange('all', TODAY, 1)).toEqual({ from: '', to: '' });
    expect(periodRange('custom', TODAY, 1)).toBeNull();
  });

  it('fiscal year presets follow the start month', () => {
    expect(periodRange('this_fiscal_year', TODAY, 7)).toEqual({ from: '2026-07-01', to: '2027-06-30' });
    expect(periodRange('last_fiscal_year', '2026-03-01', 7)).toEqual({
      from: '2024-07-01',
      to: '2025-06-30',
    });
    expect(periodRange('this_fiscal_year', TODAY, 1)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });

  it('fiscal presets match the B4 fiscal-year helpers (lib/fiscal-year) for every start month', () => {
    for (let m = 1; m <= 12; m++) {
      for (const day of ['2026-01-01', '2026-02-28', TODAY, '2028-02-29']) {
        fiscalPresets(day, m).forEach((p) =>
          expect(periodRange(p.value, day, m)).toEqual({ from: p.from, to: p.to }),
        );
      }
    }
  });

  it('a March start ending in a leap February', () => {
    expect(periodRange('this_fiscal_year', '2027-06-01', 3)).toEqual({
      from: '2027-03-01',
      to: '2028-02-29',
    });
    expect(periodRange('last_fiscal_year', '2028-02-29', 3)).toEqual({
      from: '2026-03-01',
      to: '2027-02-28',
    });
    expect(periodRange('this_fiscal_year_td', '2028-02-29', 3)).toEqual({
      from: '2027-03-01',
      to: '2028-02-29',
    });
  });

  it('every preset except custom resolves', () => {
    PERIOD_PRESETS.filter((p) => p.value !== 'custom').forEach((p) =>
      expect(periodRange(p.value, TODAY, 1)).not.toBeNull(),
    );
  });

  it('previous period has the same length', () => {
    expect(previousPeriod('2026-12-01', '2026-12-31')).toEqual({ from: '2026-10-31', to: '2026-11-30' });
  });
});
