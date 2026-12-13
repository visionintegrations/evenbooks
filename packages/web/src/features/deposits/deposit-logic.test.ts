import { describe, expect, it } from 'vitest';
import type { OpenInvoice } from '@/data/types';
import {
  applyProblems,
  depositProblems,
  depositStatusLabel,
  invoiceDepositProblems,
  refundProblems,
} from './deposit-logic';

const inv = (id: string, balance: number, invoiceDate = '2026-12-02'): OpenInvoice => ({
  id,
  invoiceNo: id,
  invoiceDate,
  dueDate: '2026-12-30',
  total: balance,
  balance,
});

describe('customer deposit rules', () => {
  it('requires a customer, date, deposit account and a positive amount', () => {
    expect(depositProblems({ customerId: '', depositDate: '', depositAccountId: '', amount: 0 })).toEqual({
      customerId: 'Choose a customer',
      depositDate: 'Enter the date received',
      depositAccountId: 'Choose an account to deposit to',
      amount: 'Enter an amount more than zero',
    });
    expect(
      depositProblems({ customerId: '1', depositDate: '2026-12-01', depositAccountId: 'u', amount: 1 }),
    ).toEqual({});
  });

  it('apply: within the unused amount and each invoice balance, dated on or after the deposit', () => {
    const invoices = [inv('a', 50_000), inv('b', 20_000)];
    const base = { remaining: 60_000, depositDate: '2026-12-01', date: '2026-12-05', invoices };
    expect(applyProblems({ ...base, alloc: { a: 40_000, b: 20_000 } })).toEqual([]);
    expect(applyProblems({ ...base, alloc: {} })).toEqual([
      'Enter an amount to apply to at least one invoice.',
    ]);
    expect(applyProblems({ ...base, alloc: { a: 50_000, b: 20_000 } })).toEqual([
      'The amounts are more than the unused deposit ($600.00).',
    ]);
    expect(applyProblems({ ...base, remaining: 999_999, alloc: { b: 20_001 } })).toEqual([
      'Invoice b: the amount is more than its open balance.',
    ]);
    expect(applyProblems({ ...base, date: '2026-11-30', alloc: { a: 1 } })).toEqual([
      'The date can’t be before the deposit date.',
      'Invoice a: the date can’t be before the invoice date.',
    ]);
    expect(applyProblems({ ...base, invoices: [inv('a', 100, '2026-12-09')], alloc: { a: 1 } })).toEqual([
      'Invoice a: the date can’t be before the invoice date.',
    ]);
  });

  it('refund: account required, amount within the unused part', () => {
    const base = { remaining: 10_000, depositDate: '2026-12-01', date: '2026-12-02' };
    expect(refundProblems({ ...base, accountId: 'b1', amount: 10_000 })).toEqual({});
    expect(refundProblems({ ...base, accountId: '', amount: 10_001, date: '2026-11-01' })).toEqual({
      accountId: 'Choose the account the refund is paid from',
      amount: 'The refund is more than the unused deposit ($100.00).',
      date: 'The date can’t be before the deposit date.',
    });
    expect(refundProblems({ ...base, accountId: 'b1', amount: 0 }).amount).toBe(
      'Enter an amount more than zero',
    );
  });

  it('invoice Deposit field: not negative, not above the total', () => {
    expect(invoiceDepositProblems(100_00, 0, '')).toBeNull();
    expect(invoiceDepositProblems(100_00, 40_00, 'u')).toBeNull();
    expect(invoiceDepositProblems(100_00, 100_01, 'u')).toBe(
      'The deposit can’t be more than the invoice total.',
    );
    expect(invoiceDepositProblems(100_00, -1, 'u')).toBe('The deposit can’t be negative.');
    expect(invoiceDepositProblems(100_00, 1, '')).toBe('Choose an account to deposit to.');
  });

  it('labels statuses', () => {
    expect(depositStatusLabel('open')).toBe('Unapplied');
    expect(depositStatusLabel('partially_applied')).toBe('Partially applied');
    expect(depositStatusLabel('closed')).toBe('Applied');
    expect(depositStatusLabel('voided')).toBe('Voided');
  });
});
