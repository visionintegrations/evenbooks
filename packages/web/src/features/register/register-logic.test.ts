import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { mapObReport, type ObRawReport } from '@/features/reports/report-model';
import {
  filterRegister,
  hasRegister,
  periodRange,
  registerColumns,
  registerFromReport,
  registerHref,
  registerTypes,
} from './register-logic';
import { fetchRegister, registerQuery } from './register-data';

/** The engine's one-account transaction report, camelised as `request()` returns it. */
const report = (): ObRawReport => ({
  title: 'Transaction Detail by Account',
  columns: [],
  rows: [
    {
      id: 'account_7',
      rowType: 'section',
      cells: { date: 'Checking' },
      children: [
        { id: 'account_7_opening', rowType: 'data', cells: { memo: 'Beginning Balance', balance: 100 } },
        {
          id: 'line_1',
          rowType: 'data',
          cells: {
            date: '2026-12-01',
            transactionType: 'Expense',
            num: 'EXP-1',
            name: 'Tent Supply Co',
            memo: 'Poles',
            split: 'Rent',
            amount: -33.33,
            balance: 66.67,
          },
          link: { referenceType: 'Expense', referenceId: 12 },
        },
        {
          id: 'line_2',
          rowType: 'data',
          cells: {
            date: '2026-12-02',
            transactionType: 'Payment',
            num: 'PR-1',
            name: 'Smith Wedding',
            memo: '',
            split: 'Accounts Receivable (A/R)',
            amount: 1000,
            balance: 1066.67,
          },
          link: { referenceType: 'PaymentReceive', referenceId: 3 },
        },
        { id: 'account_7_total', rowType: 'total', cells: { date: 'Total for Checking', amount: 1066.67 } },
      ],
    },
    { id: 'grand_total', rowType: 'grand_total', cells: { date: 'TOTAL', amount: 1066.67 } },
  ],
});

describe('register logic (M8 P7)', () => {
  it('maps the report to rows: beginning balance, sides by sign, running balance, ending balance', () => {
    const data = registerFromReport(mapObReport(report()));
    expect(data.beginning).toBe(10000);
    expect(data.ending).toBe(106667);
    expect(data.rows.map((r) => [r.id, r.increase, r.decrease, r.balance])).toEqual([
      ['account_7_opening', null, null, 10000],
      ['line_1', null, 3333, 6667],
      ['line_2', 100000, null, 106667],
    ]);
    expect(data.rows[1]).toMatchObject({
      date: '2026-12-01',
      type: 'Expense',
      refNo: 'EXP-1',
      payee: 'Tent Supply Co',
      memo: 'Poles',
      account: 'Rent',
      link: { referenceType: 'Expense', referenceId: '12' },
    });
    expect(data.rows[0]).toMatchObject({ opening: true, memo: 'Beginning balance', link: null });
  });

  it('an empty register ends at its beginning balance', () => {
    const data = registerFromReport(
      mapObReport({
        title: 't',
        columns: [],
        rows: [{ id: 'grand_total', rowType: 'grand_total', cells: { amount: 0 } }],
      }),
    );
    expect(data).toEqual({ rows: [], beginning: 0, ending: 0 });
  });

  it('labels the money columns by account type', () => {
    expect(registerColumns('bank')).toEqual({ decrease: 'Payment', increase: 'Deposit', first: 'decrease' });
    expect(registerColumns('cash').increase).toBe('Deposit');
    expect(registerColumns('credit-card')).toEqual({
      increase: 'Charge',
      decrease: 'Payment',
      first: 'increase',
    });
    expect(registerColumns('accounts-payable').increase).toBe('Billed');
    expect(registerColumns('fixed-asset')).toMatchObject({ increase: 'Increase', decrease: 'Decrease' });
  });

  it('periods: month, quarter, year and custom ranges', () => {
    const today = '2026-11-14';
    expect(periodRange('all', today)).toEqual({ from: '', to: '' });
    expect(periodRange('this-month', today)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(periodRange('this-month', '2026-12-31')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(periodRange('this-month', '2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(periodRange('this-quarter', today)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(periodRange('this-quarter', '2026-05-01')).toEqual({ from: '2026-04-01', to: '2026-06-30' });
    expect(periodRange('this-year', today)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(periodRange('last-year', today)).toEqual({ from: '2025-01-01', to: '2025-12-31' });
    expect(periodRange('custom', today, { from: '2026-03-01' })).toEqual({ from: '2026-03-01', to: '' });
  });

  it('filters keep running balances and the beginning row; newest first reverses', () => {
    const { rows } = registerFromReport(mapObReport(report()));
    expect(filterRegister(rows, { search: 'tent' }).map((r) => r.id)).toEqual([
      'account_7_opening',
      'line_1',
    ]);
    expect(filterRegister(rows, { type: 'Payment' }).map((r) => [r.id, r.balance])).toEqual([
      ['account_7_opening', 10000],
      ['line_2', 106667],
    ]);
    expect(filterRegister(rows, { search: 'pr-1' }).map((r) => r.id)).toEqual([
      'account_7_opening',
      'line_2',
    ]);
    expect(filterRegister(rows, { newestFirst: true }).map((r) => r.id)).toEqual([
      'line_2',
      'line_1',
      'account_7_opening',
    ]);
    expect(registerTypes(rows)).toEqual(['Expense', 'Payment']);
  });

  it('opens the screen of each record type that has one (payments included); others have no link', () => {
    expect(registerHref({ referenceType: 'Expense', referenceId: '12' })).toBe('/expenses/12');
    expect(registerHref({ referenceType: 'SaleInvoice', referenceId: '4' })).toBe('/invoices/4');
    expect(registerHref({ referenceType: 'Bill', referenceId: '5' })).toBe('/bills/5');
    expect(registerHref({ referenceType: 'ManualJournal', referenceId: '6' })).toBe('/journal-entries/6');
    expect(registerHref({ referenceType: 'PaymentReceive', referenceId: '3' })).toBe('/payments/3');
    expect(registerHref({ referenceType: 'BillPayment', referenceId: '7' })).toBe('/bill-payments/7');
    expect(registerHref({ referenceType: 'BankDeposit', referenceId: '8' })).toBe('/bank-deposits/8');
    expect(registerHref({ referenceType: 'Transfer', referenceId: '9' })).toBeNull();
    expect(registerHref(null)).toBeNull();
  });

  it('balance-sheet accounts have a register', () => {
    expect(hasRegister({ balanceSheet: true })).toBe(true);
    expect(hasRegister({ balanceSheet: false })).toBe(false);
  });
});

describe('register wire shape (M8 P7)', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('asks for one account without sub-accounts, with the beginning balance, open end far ahead', async () => {
    expect(registerQuery('7', { from: '', to: '' })).toEqual({
      accountIds: '7',
      includeSubaccounts: false,
      openingBalance: true,
      groupBy: 'account',
      layout: 'lines',
      basis: 'accrual',
      fromDate: undefined,
      toDate: '2099-12-31',
    });
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/ob/reports/transactions'
        ? {
            body: {
              ...report(),
              rows: report().rows.map((r) => ({
                ...r,
                children: r.children?.map((c) => ({
                  ...c,
                  cells: Object.fromEntries(
                    Object.entries(c.cells ?? {}).map(([k, v]) => [
                      k === 'transactionType' ? 'transaction_type' : k,
                      v,
                    ]),
                  ),
                })),
              })),
            },
          }
        : undefined,
    );
    const data = await fetchRegister('7', { from: '2026-12-01', to: '2026-12-31' });
    const search = new URLSearchParams(calls[0]!.search);
    expect(Object.fromEntries(search)).toEqual({
      accountIds: '7',
      includeSubaccounts: 'false',
      openingBalance: 'true',
      groupBy: 'account',
      layout: 'lines',
      basis: 'accrual',
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
    });
    expect(data.rows[1]!.type).toBe('Expense');
    expect(data.ending).toBe(106667);
  });
});
