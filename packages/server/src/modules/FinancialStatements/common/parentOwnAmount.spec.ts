import { ProfitLossSheetTable } from '../modules/ProfitLossSheet/ProfitLossSheetTable';
import { BalanceSheetTable } from '../modules/BalanceSheet/BalanceSheetTable';

const i18n: any = {
  t: (key: string, opts?: any) =>
    key === 'financial_sheet.total_row' ? `Total ${opts.args.value}` : key,
};

const money = (amount: number) => ({
  amount,
  formattedAmount: amount.toFixed(2),
  currencyCode: 'USD',
});
const pct = (amount: number) => ({
  amount,
  formattedAmount: `${(amount * 100).toFixed(2)}%`,
});

const account = (id: number, name: string, fields: any, children?: any[]) => ({
  id,
  name,
  nodeType: 'ACCOUNT',
  ...fields,
  ...(children ? { children } : {}),
});
const section = (fields: any, children: any[]) => ({
  id: 'INCOME',
  name: 'Income',
  nodeType: 'ACCOUNTS',
  ...fields,
  children,
});

const query: any = { fromDate: '2026-01-01', toDate: '2026-02-28' };

const flatten = (rows: any[]): string[][] =>
  rows.flatMap((row) => [
    row.cells.map((c) => c.value),
    ...flatten(row.children ?? []),
  ]);

const tables: [string, (data: any, q: any) => any][] = [
  ['Profit and Loss', (d, q) => new ProfitLossSheetTable(d, q, i18n)],
  ['Balance Sheet', (d, q) => new BalanceSheetTable(d, q, i18n)],
];

describe.each(tables)('%s: a parent account’s own amount', (_name, build) => {
  it('shows on the parent row, with the rolled-up sum on the Total row', () => {
    const data = [
      section({ total: money(150) }, [
        account(1, 'Sales', { total: money(150) }, [
          account(2, 'Online', { total: money(50) }, [
            account(3, 'Web', { total: money(20) }),
          ]),
        ]),
      ]),
    ];
    const rows = build(data, query).tableRows();

    expect(flatten(rows)).toEqual([
      ['Income', '150.00'],
      ['Sales', '100.00'],
      ['Online', '30.00'],
      ['Web', '20.00'],
      ['Total Online', '50.00'],
      ['Total Sales', '150.00'],
      ['Total Income', '150.00'],
    ]);
    expect(rows[0].children[0].ownCells).toBeUndefined();
    // The report data itself keeps the rolled-up total.
    expect(data[0].children[0].total.amount).toBe(150);
  });

  it('is blank when nothing is posted to the parent itself', () => {
    const data = [
      account(1, 'Sales', { total: money(0.3) }, [
        account(2, 'A', { total: money(0.1) }),
        account(3, 'B', { total: money(0.2) }),
      ]),
    ];
    expect(flatten(build(data, query).tableRows())).toEqual([
      ['Sales', ''],
      ['A', '0.10'],
      ['B', '0.20'],
      ['Total Sales', '0.30'],
    ]);
  });
});

describe('a parent account’s own comparison and percentage columns', () => {
  const figures = (total: number, previous: number, base: number) => ({
    total: money(total),
    percentageIncome: pct(total / base),
    previousYear: money(previous),
    previousYearChange: money(total - previous),
    previousYearPercentage: pct((total - previous) / previous),
  });

  it('are worked out from the own amounts, not the rolled-up ones', () => {
    const data = [
      account(1, 'Sales', figures(150, 100, 200), [
        account(2, 'Online', figures(50, 75, 200)),
      ]),
    ];
    const table = new ProfitLossSheetTable(
      data,
      {
        ...query,
        percentageIncome: true,
        previousYear: true,
        previousYearAmountChange: true,
        previousYearPercentageChange: true,
      },
      i18n,
    );
    const [parent, , total] = flatten(table.tableRows());

    // name, total, % of income, previous year, change, % change
    expect(parent).toEqual([
      'Sales',
      '100.00',
      '%50.00',
      '25.00',
      '75.00',
      '%300.00',
    ]);
    expect(total).toEqual([
      'Total Sales',
      '150.00',
      '75.00%',
      '100.00',
      '50.00',
      '50.00%',
    ]);
  });

  it('are worked out per date column', () => {
    const month = (amount: number) => ({
      fromDate: { date: new Date('2026-01-01') },
      toDate: { date: new Date('2026-01-31') },
      total: money(amount),
    });
    const node = (id: number, name: string, a: number, b: number, c?: any[]) =>
      account(
        id,
        name,
        { total: money(a + b), horizontalTotals: [month(a), month(b)] },
        c,
      );
    const table = new ProfitLossSheetTable(
      [node(1, 'Sales', 60, 40, [node(2, 'Online', 60, 10)])],
      {
        ...query,
        displayColumnsType: 'date_periods',
        displayColumnsBy: 'month',
      },
      i18n,
    );
    const [parent, , total] = flatten(table.tableRows());

    expect(parent).toEqual(['Sales', '', '30.00']);
    expect(total).toEqual(['Total Sales', '60.00', '40.00']);
  });
});
