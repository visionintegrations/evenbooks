import { describe, expect, it } from 'vitest';
import { reportDef } from './catalog';
import {
  BUDGET_PERIOD,
  defaultPeriod,
  drillHeader,
  parseReportSearch,
  resolveDates,
  toReportParams,
  transactionHref,
} from './viewer-search';

const pnl = reportDef('profit-and-loss')!;
const aging = reportDef('ar-aging-summary')!;
const TODAY = '2026-05-20';

describe('parseReportSearch', () => {
  it('keeps valid params and drops junk', () => {
    expect(
      parseReportSearch({
        period: 'last_month',
        from: '2026-01-01',
        to: 'nope',
        basis: 'cash',
        rows: 'weird',
        classIds: '3,x,4',
        locationIds: [7],
        drill: { accountIds: [12, 'a'], fromDate: '2026-01-01', 'bad key': 1, nested: { x: 1 } },
        saved: 'sr1',
      }),
    ).toEqual({
      period: 'last_month',
      from: '2026-01-01',
      basis: 'cash',
      classIds: ['3', '4'],
      locationIds: ['7'],
      drill: { accountIds: ['12', 'a'], fromDate: '2026-01-01' },
      saved: 'sr1',
    });
  });
});

describe('fiscal-year periods follow the company start month', () => {
  it('This fiscal year and Last fiscal year with an April start', () => {
    expect(resolveDates(pnl, { period: 'this_fiscal_year' }, TODAY, 4)).toEqual({
      from: '2026-04-01',
      to: '2027-03-31',
    });
    expect(toReportParams(pnl, { period: 'last_fiscal_year' }, TODAY, 4)).toMatchObject({
      from: '2025-04-01',
      to: '2026-03-31',
    });
    expect(toReportParams(pnl, { period: 'this_fiscal_year_td' }, TODAY, 4)).toMatchObject({
      from: '2026-04-01',
      to: TODAY,
    });
  });

  it('before the start month, This fiscal year began last calendar year (October start)', () => {
    expect(resolveDates(pnl, { period: 'this_fiscal_year' }, TODAY, 10)).toEqual({
      from: '2025-10-01',
      to: '2026-09-30',
    });
  });

  it('calendar presets ignore the fiscal start month', () => {
    expect(resolveDates(pnl, { period: 'this_year' }, TODAY, 4)).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    });
    expect(resolveDates(pnl, {}, TODAY, 4)).toEqual({ from: '2026-01-01', to: TODAY });
  });
});

describe('resolveDates and toReportParams', () => {
  it('defaults period reports to this year-to-date and as-of reports to today', () => {
    expect(resolveDates(pnl, {}, TODAY, 1)).toEqual({ from: '2026-01-01', to: '2026-05-20' });
    expect(resolveDates(aging, {}, TODAY, 1)).toEqual({ from: '', to: '2026-05-20' });
  });

  it('uses custom dates and drops filters the report does not support', () => {
    expect(
      toReportParams(
        pnl,
        { from: '2026-02-01', to: '2026-02-28', classIds: ['3'], contactIds: ['9'] },
        TODAY,
        1,
      ),
    ).toEqual({ from: '2026-02-01', to: '2026-02-28', basis: 'accrual', rows: 'active', classIds: ['3'] });
    expect(
      toReportParams(aging, { period: 'last_month', contactIds: ['9'], basis: 'cash' }, TODAY, 1),
    ).toEqual({
      from: '',
      to: '2026-04-30',
      rows: 'active',
      contactIds: ['9'],
    });
  });
});

describe('display columns by', () => {
  it('keeps a column choice the report offers and drops the rest', () => {
    expect(parseReportSearch({ columns: 'months' }).columns).toBe('months');
    expect(parseReportSearch({ columns: 'weeks' }).columns).toBeUndefined();
    expect(toReportParams(pnl, { columns: 'customers' }, TODAY, 1).columns).toBe('customers');
    const bs = reportDef('balance-sheet')!;
    expect(toReportParams(bs, { columns: 'quarters' }, TODAY, 1).columns).toBe('quarters');
    expect(toReportParams(bs, { columns: 'customers' }, TODAY, 1).columns).toBeUndefined();
    expect(toReportParams(aging, { columns: 'months' }, TODAY, 1).columns).toBeUndefined();
  });
});

describe('transactionHref', () => {
  it('opens screens the web has and nothing else', () => {
    expect(transactionHref({ referenceType: 'SaleInvoice', referenceId: '5' })).toBe('/invoices/5');
    expect(transactionHref({ referenceType: 'Bill', referenceId: '6' })).toBe('/bills/6');
    expect(transactionHref({ referenceType: 'ManualJournal', referenceId: '1' })).toBeNull();
    expect(transactionHref({ referenceType: 'BankDeposit', referenceId: '7' })).toBe('/bank-deposits/7');
    expect(transactionHref({ referenceType: 'CreditCardCredit', referenceId: '8' })).toBe(
      '/credit-card-credits/8',
    );
  });
});

describe('drillHeader', () => {
  it("shows the drill's own period and basis, not the viewer's controls", () => {
    expect(
      drillHeader({ accountIds: ['1'], fromDate: '2026-01-01', toDate: '2026-03-31', basis: 'cash' }),
    ).toEqual({
      period: '01/01/2026 - 03/31/2026',
      basis: 'Cash Basis',
      to: '2026-03-31',
    });
  });

  it('reads a balance sheet drill (no start date) as all dates through the end date', () => {
    expect(drillHeader({ accountIds: ['1'], toDate: '2026-06-30', basis: 'accrual' })).toEqual({
      period: 'All dates through 06/30/2026',
      basis: 'Accrual Basis',
      to: '2026-06-30',
    });
    expect(drillHeader({ accountIds: ['1'] })).toEqual({ period: 'All dates', basis: '', to: '' });
  });
});

describe('budget reports', () => {
  const bva = reportDef('budget-vs-actuals')!;

  it('opens on the budget fiscal year and passes the budget', () => {
    expect(defaultPeriod(bva)).toBe(BUDGET_PERIOD);
    expect(resolveDates(bva, {}, TODAY, 1)).toEqual({ from: '', to: '' });
    const search = parseReportSearch({ budgetId: '7', columns: 'subdivision', basis: 'cash' });
    expect(search).toEqual({ budgetId: '7', columns: 'subdivision', basis: 'cash' });
    expect(toReportParams(bva, search, TODAY, 1)).toMatchObject({
      from: '',
      to: '',
      basis: 'cash',
      columns: 'subdivision',
      budgetId: '7',
    });
    expect(parseReportSearch({ budgetId: 'x;drop' })).toEqual({});
    // Other reports ignore a budget id.
    expect(toReportParams(pnl, search, TODAY, 1).budgetId).toBeUndefined();
  });
});
