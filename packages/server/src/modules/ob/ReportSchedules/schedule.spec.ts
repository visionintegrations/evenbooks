import {
  firstRunOnOrAfter,
  nextRunAfter,
  pastEndDate,
  Recurrence,
  repeatLabel,
  toIso,
  validateRecurrence,
} from './schedule';

const r = (over: Partial<Recurrence>): Recurrence => ({
  repeat: 'monthly',
  startDate: '2026-01-31',
  ...over,
});

const series = (rec: Recurrence, count: number) => {
  const out = [firstRunOnOrAfter(rec, rec.startDate)];
  while (out.length < count) out.push(nextRunAfter(rec, out[out.length - 1]));
  return out;
};

describe('M7.4e schedule maths', () => {
  it('monthly on the 31st falls on each month end, incl. leap February', () => {
    expect(series(r({ dayOfMonth: 31, startDate: '2028-01-31' }), 4)).toEqual([
      '2028-01-31',
      '2028-02-29',
      '2028-03-31',
      '2028-04-30',
    ]);
  });

  it('monthly every 2 months is anchored to the start month', () => {
    const rec = r({ startDate: '2026-01-15', everyN: 2 });
    expect(series(rec, 3)).toEqual(['2026-01-15', '2026-03-15', '2026-05-15']);
    expect(firstRunOnOrAfter(rec, '2026-03-16')).toBe('2026-05-15');
  });

  it('monthly start after the chosen day moves to the next month', () => {
    const rec = r({ startDate: '2026-02-10', dayOfMonth: 1 });
    expect(firstRunOnOrAfter(rec, '2026-02-10')).toBe('2026-03-01');
  });

  it('semi-monthly on the 15th and month end', () => {
    const rec = r({
      repeat: 'semi_monthly',
      startDate: '2026-02-01',
      dayOfMonth: 15,
      secondDay: 31,
    });
    expect(series(rec, 5)).toEqual([
      '2026-02-15',
      '2026-02-28',
      '2026-03-15',
      '2026-03-31',
      '2026-04-15',
    ]);
  });

  it('weekly every 2 weeks on a weekday', () => {
    // 2026-12-14 is a Monday; weekday 5 = Friday.
    const rec = r({
      repeat: 'weekly',
      startDate: '2026-12-14',
      weekday: 5,
      everyN: 2,
    });
    expect(series(rec, 3)).toEqual(['2026-12-18', '2027-01-01', '2027-01-15']);
    expect(firstRunOnOrAfter(rec, '2026-12-19')).toBe('2027-01-01');
  });

  it('daily every 3 days skips to the next slot after a gap', () => {
    const rec = r({ repeat: 'daily', startDate: '2026-12-01', everyN: 3 });
    expect(series(rec, 3)).toEqual(['2026-12-01', '2026-12-04', '2026-12-07']);
    expect(nextRunAfter(rec, '2026-12-08')).toBe('2026-12-10');
  });

  it('date maths does not depend on DST (US spring forward)', () => {
    const rec = r({ repeat: 'daily', startDate: '2027-03-13' });
    expect(series(rec, 3)).toEqual(['2027-03-13', '2027-03-14', '2027-03-15']);
  });

  it('end on date', () => {
    const rec = r({ endType: 'on_date', endDate: '2026-03-31' });
    expect(pastEndDate(rec, '2026-03-31')).toBe(false);
    expect(pastEndDate(rec, '2026-04-30')).toBe(true);
  });

  it('validation rejects bad input', () => {
    expect(() => validateRecurrence(r({ repeat: 'hourly' as any }))).toThrow();
    expect(() => validateRecurrence(r({ startDate: '2026-02-30' }))).toThrow();
    expect(() => validateRecurrence(r({ everyN: 0 }))).toThrow();
    expect(() =>
      validateRecurrence(r({ repeat: 'semi_monthly', dayOfMonth: 15 })),
    ).toThrow();
    expect(() =>
      validateRecurrence(
        r({ repeat: 'semi_monthly', dayOfMonth: 15, secondDay: 10 }),
      ),
    ).toThrow();
    expect(() =>
      validateRecurrence(r({ endType: 'on_date', endDate: '2025-12-31' })),
    ).toThrow();
    expect(() =>
      validateRecurrence(r({ endType: 'after_n', endAfter: 0 })),
    ).toThrow();
    expect(() =>
      validateRecurrence(
        r({ repeat: 'semi_monthly', dayOfMonth: 1, secondDay: 16 }),
      ),
    ).not.toThrow();
  });

  it('labels and date parsing', () => {
    expect(repeatLabel({ repeat: 'monthly', everyN: 1 })).toBe('Every month');
    expect(repeatLabel({ repeat: 'weekly', everyN: 2 })).toBe('Every 2 weeks');
    expect(repeatLabel({ repeat: 'semi_monthly' })).toBe('Twice a month');
    expect(toIso(new Date(Date.UTC(2026, 0, 5)))).toBe('2026-01-05');
    expect(toIso('2026-01-05T00:00:00.000Z')).toBe('2026-01-05');
    expect(toIso('nope')).toBeNull();
  });
});
