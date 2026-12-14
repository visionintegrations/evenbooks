import { periodSupported, presetRange, resolvePeriod } from './period';

describe('M7.4e period resolution on the run date', () => {
  it('last month is the month before the run date', () => {
    expect(
      resolvePeriod({ period: 'last_month' }, '2027-01-01', 1, false),
    ).toEqual({
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
      preset: 'last_month',
    });
    expect(
      resolvePeriod({ period: 'last_month' }, '2028-03-31', 1, false),
    ).toEqual({
      fromDate: '2028-02-01',
      toDate: '2028-02-29',
      preset: 'last_month',
    });
  });

  it('quarters, weeks and years', () => {
    expect(presetRange('last_quarter', '2026-02-10', 1)).toEqual({
      from: '2025-10-01',
      to: '2025-12-31',
    });
    // 2026-12-16 is a Wednesday; the week starts Sunday 2026-12-13.
    expect(presetRange('last_week', '2026-12-16', 1)).toEqual({
      from: '2026-12-06',
      to: '2026-12-12',
    });
    expect(presetRange('this_year_to_last_month', '2026-01-15', 1)).toEqual({
      from: '2026-01-01',
      to: '2025-12-31',
    });
  });

  it('fiscal year presets use the start month', () => {
    expect(presetRange('this_fiscal_year', '2026-03-10', 4)).toEqual({
      from: '2025-04-01',
      to: '2026-03-31',
    });
    expect(presetRange('last_fiscal_year', '2026-05-10', 4)).toEqual({
      from: '2025-04-01',
      to: '2026-03-31',
    });
  });

  it('as-of reports use the end date only and default to today', () => {
    expect(resolvePeriod({}, '2026-06-30', 1, true)).toEqual({
      fromDate: '2026-06-30',
      toDate: '2026-06-30',
      preset: 'today',
    });
    expect(
      resolvePeriod({ period: 'last_month' }, '2026-07-02', 1, true),
    ).toEqual({
      fromDate: '2026-06-30',
      toDate: '2026-06-30',
      preset: 'last_month',
    });
  });

  it('defaults to this year-to-date and keeps custom dates fixed', () => {
    expect(resolvePeriod({}, '2026-06-30', 1, false)).toEqual({
      fromDate: '2026-01-01',
      toDate: '2026-06-30',
      preset: 'this_year_td',
    });
    expect(
      resolvePeriod(
        { from: '2025-01-01', to: '2025-03-31' },
        '2026-06-30',
        1,
        false,
      ),
    ).toEqual({
      fromDate: '2025-01-01',
      toDate: '2025-03-31',
      preset: 'custom',
    });
  });

  it('unsupported presets are refused', () => {
    expect(periodSupported({ period: 'all' }, false)).toBe(false);
    expect(periodSupported({ period: 'next_month' }, false)).toBe(false);
    expect(
      periodSupported({ period: 'custom', from: '2026-01-01' }, false),
    ).toBe(false);
    expect(resolvePeriod({ period: 'all' }, '2026-06-30', 1, false)).toBeNull();
  });
});
