import { AccountColumnSums } from '../Reports/pnlColumns';
import { AccountInfo, ReportRow } from '../Reports/report.types';
import {
  buildBudgetOverview,
  budgetReportRange,
  buildBudgetVsActuals,
  percentOfBudget,
  rowTotal,
} from './budgetReport';

const accounts: AccountInfo[] = [
  {
    id: 1,
    name: 'Design income',
    accountType: 'income',
    normal: 'credit',
    parentAccountId: null,
  },
  {
    id: 2,
    name: 'Rent',
    accountType: 'expense',
    normal: 'debit',
    parentAccountId: null,
  },
  {
    id: 3,
    name: 'Travel',
    accountType: 'expense',
    normal: 'debit',
    parentAccountId: null,
  },
];

const sums = (entries: Array<[number, string, number]>): AccountColumnSums => {
  const map: AccountColumnSums = new Map();
  entries.forEach(([id, key, cents]) => {
    const inner = map.get(id) ?? new Map();
    inner.set(key, BigInt(cents) * 10n);
    map.set(id, inner);
  });
  return map;
};

const find = (rows: ReportRow[], id: string): ReportRow | undefined => {
  for (const row of rows) {
    if (row.id === id) return row;
    const hit = find(row.children ?? [], id);
    if (hit) return hit;
  }
  return undefined;
};

describe('budgetReport', () => {
  it('percentOfBudget rounds to hundredths and is null for a zero budget', () => {
    expect(percentOfBudget(50, 200)).toBe(25);
    expect(percentOfBudget(1, 3)).toBe(33.33);
    expect(percentOfBudget(2, 3)).toBe(66.67);
    expect(percentOfBudget(-10, 40)).toBe(-25);
    expect(percentOfBudget(10, 0)).toBeNull();
  });

  it('overview: one column per group and Total, zero rows hidden', () => {
    const groups = [
      { key: 'm_2027_01', label: 'Jan 2027' },
      { key: 'm_2027_02', label: 'Feb 2027' },
    ];
    const res = buildBudgetOverview(
      accounts,
      sums([
        [1, 'm_2027_01', 100000],
        [1, 'm_2027_02', 50000],
        [2, 'm_2027_01', 30000],
      ]),
      groups,
    );
    expect(res.columns.map((c) => c.key)).toEqual([
      'name',
      'm_2027_01',
      'm_2027_02',
      'total',
    ]);
    expect(find(res.rows, 'account_1')!.cells.total).toBe(1500);
    expect(find(res.rows, 'account_3')).toBeUndefined();
    expect(rowTotal(res.rows, 'NET_INCOME')).toBe(1200);
  });

  it('overview with Total only has no hidden column', () => {
    const res = buildBudgetOverview(accounts, sums([[2, '__all', 12345]]), []);
    expect(res.columns.map((c) => c.key)).toEqual(['name', 'total']);
    expect(find(res.rows, 'account_2')!.cells).toEqual({
      name: 'Rent',
      total: 123.45,
    });
  });

  it('budget vs actuals: budget, actual, over and percent per group; totals tie', () => {
    const res = buildBudgetVsActuals(
      accounts,
      sums([
        [1, '__all', 100000],
        [2, '__all', 40000],
      ]),
      sums([
        [1, '__all', 80000],
        [3, '__all', 5000],
      ]),
      [],
    );
    expect(res.columns.map((c) => c.key)).toEqual([
      'name',
      'total__budget',
      'total__actual',
      'total__over',
      'total__pct',
    ]);
    expect(res.columns[1].group).toBe('Total');
    expect(find(res.rows, 'account_1')!.cells).toEqual({
      name: 'Design income',
      total__budget: 1000,
      total__actual: 800,
      total__over: -200,
      total__pct: 80,
    });
    // Travel has actuals only: shown, % is null.
    expect(find(res.rows, 'account_3')!.cells.total__pct).toBeNull();
    expect(rowTotal(res.rows, 'NET_INCOME', 'total__budget')).toBe(600);
    expect(rowTotal(res.rows, 'NET_INCOME', 'total__actual')).toBe(750);
  });

  it('budget vs actuals hides accounts with neither budget nor actual', () => {
    const res = buildBudgetVsActuals(
      accounts,
      sums([[1, 'c_7', 1000]]),
      sums([[1, 'c_7', 900]]),
      [{ key: 'c_7', label: 'Retail' }],
    );
    expect(find(res.rows, 'account_2')).toBeUndefined();
    expect(find(res.rows, 'account_1')!.cells.c_7__budget).toBe(10);
    expect(find(res.rows, 'account_1')!.cells.total__actual).toBe(9);
    expect(res.columns.filter((c) => c.group === 'Retail')).toHaveLength(4);
  });
});

describe('budgetReportRange', () => {
  const fy = { from: '2026-01-01', to: '2026-12-31' };

  it('runs the whole fiscal year without dates', () => {
    expect(budgetReportRange(fy.from, fy.to)).toEqual(fy);
  });

  it('widens a mid-month range to whole months, as budgets are monthly', () => {
    // Budget amounts exist per month, so the actuals cover the same months.
    expect(
      budgetReportRange(fy.from, fy.to, '2026-03-15', '2026-05-10'),
    ).toEqual({ from: '2026-03-01', to: '2026-05-31' });
    expect(
      budgetReportRange(fy.from, fy.to, '2026-02-02', '2026-02-02'),
    ).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });

  it('keeps a month-aligned range and clamps it to the fiscal year', () => {
    expect(
      budgetReportRange(fy.from, fy.to, '2026-04-01', '2026-06-30'),
    ).toEqual({ from: '2026-04-01', to: '2026-06-30' });
    expect(
      budgetReportRange(fy.from, fy.to, '2025-06-15', '2027-03-10'),
    ).toEqual(fy);
  });

  it('rejects a range that falls outside the fiscal year or runs backwards', () => {
    const errorOf = (from?: string, to?: string) => {
      try {
        budgetReportRange(fy.from, fy.to, from, to);
      } catch (e) {
        return (e as { errorType?: string }).errorType;
      }
      return undefined;
    };
    expect(errorOf('2027-02-01', '2027-03-31')).toBe(
      'BUDGET_REPORT_RANGE_INVALID',
    );
    expect(errorOf(undefined, '2025-11-30')).toBe(
      'BUDGET_REPORT_RANGE_INVALID',
    );
    expect(errorOf('2026-06-01', '2026-03-31')).toBe(
      'BUDGET_REPORT_RANGE_INVALID',
    );
  });

  it('handles a fiscal year that starts mid-calendar and leap years', () => {
    expect(
      budgetReportRange('2027-07-01', '2028-06-30', '2028-02-10T00:00:00Z'),
    ).toEqual({ from: '2028-02-01', to: '2028-06-30' });
    expect(
      budgetReportRange('2027-07-01', '2028-06-30', undefined, '2028-02-10'),
    ).toEqual({ from: '2027-07-01', to: '2028-02-29' });
  });
});
