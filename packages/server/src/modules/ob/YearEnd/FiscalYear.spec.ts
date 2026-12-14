import {
  addDaysIso,
  fiscalYearContaining,
  fiscalYearStartsBetween,
  monthFromName,
  monthName,
  previousFiscalYear,
} from './FiscalYear';

describe('FiscalYear', () => {
  it('parses month names case-insensitively and defaults to January', () => {
    expect(monthFromName('january')).toBe(1);
    expect(monthFromName('April')).toBe(4);
    expect(monthFromName('DECEMBER')).toBe(12);
    expect(monthFromName(undefined)).toBe(1);
    expect(monthFromName('')).toBe(1);
    expect(monthFromName('smarch')).toBe(1);
    expect(monthName(4)).toBe('april');
  });

  it('January fiscal year is the calendar year', () => {
    expect(fiscalYearContaining('2026-01-01', 1)).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    });
    expect(fiscalYearContaining('2026-12-31', 1)).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    });
  });

  it('April fiscal year straddles two calendar years', () => {
    expect(fiscalYearContaining('2026-03-31', 4)).toEqual({
      from: '2025-04-01',
      to: '2026-03-31',
    });
    expect(fiscalYearContaining('2026-04-01', 4)).toEqual({
      from: '2026-04-01',
      to: '2027-03-31',
    });
    expect(fiscalYearContaining('2026-12-13', 4)).toEqual({
      from: '2026-04-01',
      to: '2027-03-31',
    });
  });

  it('every start month gives a 12-month year ending the day before the next start', () => {
    for (let m = 1; m <= 12; m++) {
      const fy = fiscalYearContaining('2026-07-15', m);
      expect(fy.from.slice(5)).toBe(`${String(m).padStart(2, '0')}-01`);
      expect(addDaysIso(fy.to, 1)).toBe(
        fiscalYearContaining(addDaysIso(fy.to, 1), m).from,
      );
      expect(fy.from <= '2026-07-15' && '2026-07-15' <= fy.to).toBe(true);
    }
  });

  it('March fiscal year ends on 29 February in leap years and 28 February otherwise', () => {
    expect(fiscalYearContaining('2027-06-01', 3).to).toBe('2028-02-29');
    expect(fiscalYearContaining('2026-06-01', 3).to).toBe('2027-02-28');
    expect(fiscalYearContaining('2028-02-29', 3)).toEqual({
      from: '2027-03-01',
      to: '2028-02-29',
    });
    expect(fiscalYearContaining('2100-01-10', 3).to).toBe('2100-02-28'); // not a leap year
    expect(fiscalYearContaining('2000-01-10', 3).to).toBe('2000-02-29'); // leap year
  });

  it('previous fiscal year', () => {
    expect(previousFiscalYear('2026-05-01', 4)).toEqual({
      from: '2025-04-01',
      to: '2026-03-31',
    });
    expect(previousFiscalYear('2026-02-01', 1)).toEqual({
      from: '2025-01-01',
      to: '2025-12-31',
    });
  });

  it('adds days across month, year and leap boundaries', () => {
    expect(addDaysIso('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDaysIso('2028-03-01', -1)).toBe('2028-02-29');
    expect(addDaysIso('2026-01-01', -1)).toBe('2025-12-31');
  });

  it('lists fiscal-year starts inside a range', () => {
    expect(fiscalYearStartsBetween('2025-02-01', '2027-04-01', 4)).toEqual([
      '2025-04-01',
      '2026-04-01',
      '2027-04-01',
    ]);
    expect(fiscalYearStartsBetween('2026-04-01', '2026-04-01', 4)).toEqual([
      '2026-04-01',
    ]);
    expect(fiscalYearStartsBetween('2026-04-02', '2027-03-31', 4)).toEqual([]);
  });
});
