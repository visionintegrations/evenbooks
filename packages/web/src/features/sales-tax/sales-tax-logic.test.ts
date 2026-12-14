import { describe, expect, it } from 'vitest';
import type { TaxPeriod } from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import {
  adjustmentProblems,
  agencyProblems,
  combinedRateProblems,
  currentPeriod,
  estimatedDueDate,
  parseTaxAmount,
  paymentProblems,
  periodStatus,
  salesTaxErrorMessage,
  signedAdjustment,
} from './sales-tax-logic';

const period = (periodStart: string, periodEnd: string, filed = false, owed = 0): TaxPeriod => ({
  periodStart,
  periodEnd,
  filed,
  filedAt: filed ? '2026-11-02' : null,
  filedAmounts: null,
  collected: owed,
  adjusted: 0,
  paid: 0,
  owed,
});

describe('money entry', () => {
  it('parses to integer cents, never floats', () => {
    expect(parseTaxAmount('1,234.56')).toBe(123456);
    expect(parseTaxAmount('0.1')).toBe(10);
    expect(parseTaxAmount('0.29')).toBe(29); // 0.29 * 100 is 28.999… as a float
    expect(parseTaxAmount('$19.995')).toBe(2000);
    expect(parseTaxAmount('')).toBeNull();
    expect(parseTaxAmount('abc')).toBeNull();
  });

  it('signs an adjustment by direction', () => {
    expect(signedAdjustment('increase', 1250)).toBe(1250);
    expect(signedAdjustment('decrease', 1250)).toBe(-1250);
  });
});

describe('due date and status', () => {
  it('estimates the due date as the 20th of the month after the period ends', () => {
    expect(estimatedDueDate('2026-09-30')).toBe('2026-10-20');
    expect(estimatedDueDate('2026-12-31')).toBe('2027-01-20');
  });

  it('derives Upcoming, Due, Overdue and Filed', () => {
    const q4 = period('2026-10-01', '2026-12-31');
    expect(periodStatus(q4, '2026-12-13')).toBe('upcoming');
    expect(periodStatus(q4, '2026-12-31')).toBe('upcoming');
    expect(periodStatus(q4, '2027-01-01')).toBe('due');
    expect(periodStatus(q4, '2027-01-20')).toBe('due');
    expect(periodStatus(q4, '2027-01-21')).toBe('overdue');
    expect(periodStatus({ ...q4, filed: true }, '2027-03-01')).toBe('filed');
  });

  it('picks the oldest unfiled period that has ended, else the running one', () => {
    const periods = [
      period('2026-07-01', '2026-09-30', true),
      period('2026-10-01', '2026-12-31'),
      period('2027-01-01', '2027-03-31'),
    ];
    expect(currentPeriod(periods, '2026-12-13')?.periodStart).toBe('2026-10-01');
    expect(currentPeriod(periods, '2027-02-01')?.periodStart).toBe('2026-10-01');
    const allFiled = periods.map((p) => ({ ...p, filed: true }));
    expect(currentPeriod(allFiled, '2026-12-13')?.periodStart).toBe('2026-10-01');
    expect(currentPeriod([], '2026-12-13')).toBeNull();
    const older = [period('2026-04-01', '2026-06-30'), ...periods];
    expect(currentPeriod(older, '2026-12-13')?.periodStart).toBe('2026-04-01');
  });
});

describe('form rules', () => {
  const ok = { periodStart: '2026-10-01', paymentDate: '2026-12-13', amount: '125.00', bankAccountId: '7' };

  it('a tax payment needs a period, a date, a pay-from account and a positive amount', () => {
    expect(paymentProblems(ok)).toEqual({});
    expect(paymentProblems({ periodStart: '', paymentDate: '', amount: '', bankAccountId: '' })).toEqual({
      periodStart: 'Choose the period this pays',
      paymentDate: 'Enter the payment date',
      amount: 'Enter an amount more than zero',
      bankAccountId: 'Choose the account the money comes from',
    });
    expect(paymentProblems({ ...ok, amount: '0' }).amount).toBe('Enter an amount more than zero');
    expect(paymentProblems({ ...ok, amount: '-5' }).amount).toBe('Enter an amount more than zero');
    expect(paymentProblems({ ...ok, amount: '12x' }).amount).toBe('Enter an amount like 125.00');
  });

  it('an adjustment needs a non-zero amount, a reason, an account and a date', () => {
    const adj = {
      periodStart: '2026-10-01',
      adjustmentDate: '2026-12-13',
      amount: '10',
      accountId: '9',
      reason: 'credit',
    };
    expect(adjustmentProblems(adj)).toEqual({});
    expect(
      adjustmentProblems({ ...adj, amount: '0', reason: '', accountId: '', adjustmentDate: '' }),
    ).toEqual({
      adjustmentDate: 'Enter the adjustment date',
      amount: 'Enter an amount more than zero',
      accountId: 'Choose an income or expense account',
      reason: 'Choose a reason',
    });
  });

  it('an agency needs a name and a start date on the 1st of a month', () => {
    expect(agencyProblems({ name: 'State Revenue Office', startDate: '2026-01-01' })).toEqual({});
    expect(agencyProblems({ name: ' ', startDate: '' })).toEqual({
      name: 'Enter the agency name',
      startDate: 'Enter the first day of the first period',
    });
    expect(agencyProblems({ name: 'X', startDate: '2026-01-15' }).startDate).toBe(
      'Filing periods start on the 1st of a month',
    );
    expect(agencyProblems({ name: 'X', startDate: '1999-12-01' }).startDate).toBe(
      'Use a date on or after 01/01/2000',
    );
  });

  it('a combined rate needs a name, a code and two or more components', () => {
    expect(combinedRateProblems({ name: 'City + State', code: 'CS', componentIds: ['1', '2'] })).toEqual({});
    expect(combinedRateProblems({ name: '', code: '', componentIds: ['1'] })).toEqual({
      name: 'Enter a name',
      code: 'Enter a code',
      componentIds: 'Choose two or more rates',
    });
  });
});

describe('engine errors in plain words', () => {
  it('explains a filed period and a missing permission', () => {
    const filed = new ApiError('raw', 400, ['SALES_TAX_PERIOD_FILED']);
    expect(salesTaxErrorMessage(filed)).toMatch(/already filed/);
    expect(salesTaxErrorMessage(new ApiError('raw', 400, ['TAX_PERIOD_FILED']))).toMatch(/already filed/);
    const forbidden = new ApiError('You do not have permission to edit TaxRate', 403);
    expect(salesTaxErrorMessage(forbidden)).toBe(
      'Your role doesn’t allow this. Ask a company admin to give you access to sales tax.',
    );
    expect(salesTaxErrorMessage(new ApiError('x', 400, ['SALES_TAX_FEATURE_NOT_ENABLED']))).toMatch(
      /Turn on sales tax/,
    );
    expect(salesTaxErrorMessage(new ApiError('Something odd.', 400, ['WHATEVER']))).toBe('Something odd.');
  });
});

describe('account choices', () => {
  const acct = (id: string, accountType: string, active = true) => ({ id, accountType, active });
  const all = [
    acct('1', 'bank'),
    acct('2', 'cash'),
    acct('3', 'bank', false),
    acct('4', 'income'),
    acct('5', 'other-expense'),
    acct('6', 'tax-payable'),
  ];

  it('pays from active bank or cash accounts and adjusts against income or expense accounts', async () => {
    const { payFromAccounts, adjustmentAccounts } = await import('./sales-tax-logic');
    expect(payFromAccounts(all).map((a) => a.id)).toEqual(['1', '2']);
    expect(adjustmentAccounts(all).map((a) => a.id)).toEqual(['4', '5']);
  });
});
