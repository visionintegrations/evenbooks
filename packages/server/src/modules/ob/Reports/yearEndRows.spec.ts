import { toMilli } from './money';
import { LedgerRow } from './report.types';
import { YEAR_END_REFERENCE_TYPE, yearEndClosingRows } from './yearEndRows';

const row = (date: string, debit: number, credit: number): LedgerRow => ({
  id: 1,
  date,
  accountId: 2,
  referenceType: 'ManualJournal',
  referenceId: 1,
  debit: toMilli(debit),
  credit: toMilli(credit),
  contactId: null,
  contactName: null,
  contactKind: null,
});

describe('yearEndClosingRows (B4 roll as Retained Earnings lines)', () => {
  const rows = [
    row('2024-04-15', 0, 300), // FY Apr 2024 - Mar 2025
    row('2025-03-31', 50, 0), // same fiscal year, last day
    row('2025-04-01', 0, 20), // FY Apr 2025 - Mar 2026
    row('2025-12-01', 100, 0), // loss year: 20 - 100 = -80
  ];

  it('closes each April fiscal year on 1 April into Retained Earnings', () => {
    const out = yearEndClosingRows(rows, 9, 4, '2026-05-10');
    expect(out.map((r) => [r.date, r.credit, r.debit])).toEqual([
      ['2025-04-01', toMilli(250), 0n],
      ['2026-04-01', 0n, toMilli(80)],
    ]);
    expect(out.every((r) => r.accountId === 9)).toBe(true);
    expect(out[0].referenceType).toBe(YEAR_END_REFERENCE_TYPE);
    expect(out[0].note).toContain('2025-03-31');
    expect(new Set(out.map((r) => r.id)).size).toBe(2);
    expect(out.every((r) => r.id < 0)).toBe(true);
  });

  it('leaves the fiscal year that contains toDate open', () => {
    const out = yearEndClosingRows(rows, 9, 4, '2026-03-31');
    expect(out.map((r) => r.date)).toEqual(['2025-04-01']);
  });

  it('the same lines close on 1 January with a calendar fiscal year', () => {
    const out = yearEndClosingRows(rows, 9, 1, '2026-05-10');
    expect(out.map((r) => [r.date, r.credit, r.debit])).toEqual([
      ['2025-01-01', toMilli(300), 0n],
      ['2026-01-01', 0n, toMilli(130)],
    ]);
  });

  it('skips a year whose net income is zero', () => {
    const out = yearEndClosingRows(
      [row('2024-02-01', 0, 10), row('2024-03-01', 10, 0)],
      9,
      1,
      '2026-01-01',
    );
    expect(out).toEqual([]);
  });
});
