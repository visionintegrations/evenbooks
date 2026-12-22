import { describe, expect, it } from 'vitest';
import type { ReportTable } from '@/features/reports/report-model';
import type { BillSummary, InvoiceSummary, PaymentSummary } from './types';
import { ApiError } from '@/lib/api/errors';
import {
  agingBuckets,
  billAging,
  section,
  invoiceFigures,
  monthLabels,
  parsePnl,
  topExpenses,
  homeRanges,
  sortAccounts,
} from './home';
import { changeText } from '@/features/dashboard/DashboardPage';

const table = (rows: ReportTable['rows'], cols = ['Total']): ReportTable => ({
  title: 'P&L',
  columns: [
    { key: 'c0', label: 'Account', type: 'text' },
    ...cols.map((label, i) => ({ key: `c${i + 1}`, label, type: 'money' as const })),
  ],
  rows,
});
const row = (id: string, name: string, vals: (string | null)[], children?: ReportTable['rows']) => ({
  id,
  kind: children?.length ? ('section' as const) : ('data' as const),
  cells: Object.fromEntries([['c0', name], ...vals.map((v, i) => [`c${i + 1}`, v])]),
  ...(children ? { children } : {}),
});

describe('parsePnl', () => {
  it('reads income, expenses and net income as exact cents', () => {
    const f = parsePnl(
      table([
        row('INCOME', 'Income', ['$1,200.10']),
        row(
          'EXPENSES',
          'Expenses',
          ['$300.05'],
          [row('5', 'Rent', ['$200.00']), row('6', 'Fuel', ['$100.05'])],
        ),
        row('NET_INCOME', 'Net Income', ['$900.05']),
      ]),
    );
    expect(f.income).toEqual([120010]);
    expect(f.expenses).toEqual([30005]);
    expect(f.net).toEqual([90005]);
    expect(f.expenseLines).toEqual([
      { name: 'Rent', amount: 20000 },
      { name: 'Fuel', amount: 10005 },
    ]);
  });

  it('an empty company is all zeros', () => {
    const f = parsePnl(
      table([
        row('INCOME', 'Income', ['$0.00']),
        row('EXPENSES', 'Expenses', ['$0.00']),
        row('NET_INCOME', 'Net Income', ['$0.00']),
      ]),
    );
    expect(f).toEqual({
      income: [0],
      cogs: [0],
      expenses: [0],
      otherIncome: [0],
      otherExpenses: [0],
      net: [0],
      expenseLines: [],
    });
  });

  it('reads the Total child when the section row itself is blank, and negative nets in brackets', () => {
    const f = parsePnl(
      table([
        {
          ...row('INCOME', 'Income', [''], [row('1', 'Sales', ['$50.00'])]),
          children: [
            row('1', 'Sales', ['$50.00']),
            { id: 't', kind: 'total' as const, cells: { c0: 'Total Income', c1: '$50.00' } },
          ],
        },
        row('NET_INCOME', 'Net Income', ['($20.00)']),
      ]),
    );
    expect(f.income).toEqual([5000]);
    expect(f.net).toEqual([-2000]);
  });

  it('counts a parent account with its sub-accounts in the expense breakdown', () => {
    const total = (id: string, name: string, v: string) => ({
      id,
      kind: 'total' as const,
      cells: { c0: name, c1: v },
    });
    const f = parsePnl(
      table([
        row(
          'EXPENSES',
          'Expenses',
          ['$700.00'],
          [
            row(
              '5',
              'Utilities',
              ['$100.00'],
              [row('6', 'Power', ['$500.00']), total('t5', 'Total Utilities', '$600.00')],
            ),
            row('7', 'Rent', ['$100.00']),
            total('t', 'Total Expenses', '$700.00'),
          ],
        ),
      ]),
    );
    expect(f.expenseLines).toEqual([
      { name: 'Utilities', amount: 60000 },
      { name: 'Rent', amount: 10000 },
    ]);
    expect(f.expenseLines.reduce((sum, l) => sum + l.amount, 0)).toBe(f.expenses[0]);
  });

  it('keeps one value per month column and drops the Total column', () => {
    const f = parsePnl(
      table(
        [
          row('INCOME', 'Income', ['$1.00', '$2.00', '$3.00']),
          row('NET_INCOME', 'Net', ['$1.00', '$2.00', '$3.00']),
        ],
        ['Oct', 'Nov', 'Total'],
      ),
    );
    expect(f.income).toEqual([100, 200]);
  });
});

describe('expenses and labels', () => {
  it('rolls everything past the top five into Other', () => {
    const lines = [90, 80, 70, 60, 50, 40, 30].map((amount, i) => ({ name: `A${i}`, amount }));
    const top = topExpenses(lines);
    expect(top).toHaveLength(6);
    expect(top[5]).toEqual({ name: 'Other', amount: 70 });
  });
  it('labels the last months ending now', () => {
    expect(monthLabels('2026-02-10', 3)).toEqual(['Dec', 'Jan', 'Feb']);
  });
  it('claims no change when last month had no profit', () => {
    const v = 'the month before';
    expect(changeText(500, null, false, v)).toBe('');
    expect(changeText(500, 0, false, v)).toBe('');
    expect(changeText(150, 100, false, v)).toBe('+50% from the month before');
    expect(changeText(150, 100, true, v)).not.toMatch(/50/);
  });
});

describe('cost of goods sold and other income', () => {
  it('reads them so that the lines add up to net income', () => {
    const f = parsePnl(
      table([
        row('INCOME', 'Income', ['$1,000.00']),
        row('COST_OF_SALES', 'Cost of sales', ['$300.10']),
        row('GROSS_PROFIT', 'Gross profit', ['$699.90']),
        row('EXPENSES', 'Expenses', ['$200.00']),
        row('OTHER_INCOME', 'Other income', ['$50.00']),
        row('OTHER_EXPENSES', 'Other expenses', ['$20.00']),
        row('NET_INCOME', 'Net Income', ['$529.90']),
      ]),
    );
    expect([f.income, f.cogs, f.expenses, f.otherIncome, f.otherExpenses, f.net]).toEqual([
      [100000],
      [30010],
      [20000],
      [5000],
      [2000],
      [52990],
    ]);
  });
});

describe('tile periods', () => {
  const r = homeRanges;
  it('compares each period with the equivalent one before it', () => {
    const today = '2026-12-21';
    expect(r('this_month', today)).toEqual({
      current: { from: '2026-12-01', to: today },
      previous: { from: '2026-11-01', to: '2026-11-21' },
    });
    expect(r('last_month', today)).toEqual({
      current: { from: '2026-11-01', to: '2026-11-30' },
      previous: { from: '2026-10-01', to: '2026-10-31' },
    });
    expect(r('last_30_days', today)).toEqual({
      current: { from: '2026-11-22', to: today },
      previous: { from: '2026-10-23', to: '2026-11-21' },
    });
    expect(r('this_quarter', today)).toEqual({
      current: { from: '2026-10-01', to: today },
      previous: { from: '2026-07-01', to: '2026-09-21' },
    });
    expect(r('this_year', today)).toEqual({
      current: { from: '2026-01-01', to: today },
      previous: { from: '2025-01-01', to: '2025-12-21' },
    });
  });
  it('keeps month ends whole and clamps days a shorter month lacks', () => {
    expect(r('this_month', '2026-11-30').previous.to).toBe('2026-10-31');
    expect(r('this_month', '2026-03-30').previous.to).toBe('2026-02-28');
    expect(r('this_year', '2028-02-29').previous.to).toBe('2027-02-28');
  });
});

describe('sortAccounts', () => {
  it('puts accounts with nothing in them last and otherwise keeps the order', () => {
    const a = (id: string, booksBalance: number, bankBalance: number | null = null, toReview = 0) => ({
      id,
      name: id,
      booksBalance,
      bankBalance,
      toReview,
      updated: '',
    });
    const sorted = sortAccounts([a('zero', 0), a('books', 5), a('bank', 0, -2), a('review', 0, 0, 1)]);
    expect(sorted.map((x) => x.id)).toEqual(['books', 'bank', 'review', 'zero']);
  });
});

describe('invoices and aging from documents', () => {
  const today = '2026-12-18';
  const inv = (o: Partial<InvoiceSummary>): InvoiceSummary => ({
    id: '1',
    invoiceNo: 'I1',
    customerId: '1',
    customerName: 'C',
    invoiceDate: '2026-11-01',
    dueDate: '2026-12-01',
    total: 10000,
    balance: 10000,
    paid: 0,
    delivered: true,
    ...o,
  });
  it('buckets by days past due and skips drafts and settled invoices', () => {
    const f = invoiceFigures(
      [
        inv({ id: 'a', dueDate: '2026-12-25', balance: 100 }),
        inv({ id: 'b', dueDate: '2026-12-10', balance: 200 }),
        inv({ id: 'c', dueDate: '2026-10-01', balance: 400 }),
        inv({ id: 'd', dueDate: '2026-01-01', balance: 800 }),
        inv({ id: 'e', delivered: false, balance: 999 }),
        inv({ id: 'f', balance: 0 }),
      ],
      [],
      today,
    );
    expect(f.ar.map((r) => r.amount)).toEqual([100, 200, 0, 400, 800]);
    expect(f.widget).toMatchObject({ unpaidOverdue: 1400, unpaidNotDue: 100, overdueCount: 3, openCount: 4 });
  });
  it('does not show unread payments as zero', () => {
    expect(invoiceFigures([], null, '2026-12-18').widget.paidLast30).toBeNull();
  });

  it('converts a foreign balance at its rate and counts payments of the last 30 days', () => {
    const pay = (paymentDate: string, amount: number): PaymentSummary =>
      ({ id: paymentDate, paymentNo: '', customerId: '1', paymentDate, amount }) as PaymentSummary;
    const f = invoiceFigures(
      [inv({ dueDate: '2026-12-25', balance: 10000, currency: 'EUR', exchangeRate: '1.1' })],
      [pay('2026-12-10', 500), pay('2026-10-10', 900)],
      today,
    );
    expect(f.ar[0]!.amount).toBe(11000);
    expect(f.widget.paidLast30).toBe(500);
  });
  it('an empty company has all zero buckets', () => {
    expect(invoiceFigures([], [], today).ar.every((r) => r.amount === 0)).toBe(true);
    expect(agingBuckets([], today)).toHaveLength(5);
    expect(billAging([], today).every((r) => r.amount === 0)).toBe(true);
  });
  it('ages open bills only', () => {
    const bill = (o: Partial<BillSummary>) =>
      ({
        id: '1',
        billDate: '2026-11-01',
        dueDate: '2026-12-01',
        balance: 300,
        open: true,
        ...o,
      }) as BillSummary;
    expect(billAging([bill({}), bill({ open: false })], today).map((r) => r.amount)).toEqual([
      0, 300, 0, 0, 0,
    ]);
  });
});

describe('section', () => {
  it('maps a plain 403 to denied but a suspended company to an error with its message', async () => {
    expect(await section(() => Promise.reject(new ApiError('no', 403)))).toEqual({ status: 'denied' });
    const r = await section(() =>
      Promise.reject(new ApiError('This company is suspended.', 403, ['COMPANY_SUSPENDED'])),
    );
    expect(r).toEqual({ status: 'error', message: 'This company is suspended.' });
  });
});
