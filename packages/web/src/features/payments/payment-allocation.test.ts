import { describe, expect, it } from 'vitest';
import type { OpenInvoice } from '@/data/types';
import type { OpenCredit } from '@/data/sales-forms';
import {
  allocateCredits,
  autoApply,
  creditKey,
  creditProblems,
  creditToUse,
  paymentProblems,
  paymentTotals,
  toggleRow,
} from './payment-allocation';

const inv = (id: string, dueDate: string, balance: number): OpenInvoice => ({
  id,
  invoiceNo: id,
  invoiceDate: '2026-11-01',
  dueDate,
  total: balance,
  balance,
});
const invoices = [
  inv('b', '2026-12-20', 5_000),
  inv('a', '2026-12-01', 120_000),
  inv('c', '2027-01-05', 3_000),
];

describe('receive payment allocation', () => {
  it('applies the amount received to the oldest due invoices first', () => {
    expect(autoApply(122_500, invoices)).toEqual({ a: 120_000, b: 2_500, c: 0 });
  });

  it('never applies more than an open balance, leaving the rest as credit', () => {
    const alloc = autoApply(200_000, invoices);
    expect(alloc).toEqual({ a: 120_000, b: 5_000, c: 3_000 });
    expect(paymentTotals(200_000, alloc)).toEqual({ amountToApply: 128_000, amountToCredit: 72_000 });
  });

  it('ticking a row fills its open balance; unticking clears it', () => {
    let alloc = toggleRow({}, invoices[0]!, true);
    expect(alloc.b).toBe(5_000);
    alloc = toggleRow(alloc, invoices[0]!, false);
    expect(alloc.b).toBe(0);
  });

  it('blocks payments above the open balance, applied more than received, and empty payments', () => {
    expect(paymentProblems(5_000, { b: 6_000 }, invoices).map((p) => p.message)).toEqual([
      'Invoice b: payment is more than its open balance.',
      'The payments applied are more than the amount received.',
    ]);
    expect(paymentProblems(0, {}, invoices)[0]?.field).toBe('amount');
    expect(paymentProblems(5_000, { b: 5_000 }, invoices)).toEqual([]);
  });
});

describe('P4d credits in receive payment', () => {
  const credit = (id: string, remaining: number, kind: OpenCredit['kind'] = 'credit-memo'): OpenCredit => ({
    kind,
    id,
    number: id,
    date: '2026-11-15',
    total: remaining,
    remaining,
  });

  it('uses each credit on the oldest invoices first and leaves the rest as the cash part', () => {
    // a 1,200.00 (due 12-01), b 50.00 (due 12-20); both fully paid.
    const alloc = { a: 120_000, b: 5_000, c: 0 };
    const { uses, cash } = allocateCredits(
      [
        { credit: credit('cm1', 3_000), amount: 3_000 },
        { credit: credit('p7', 120_000, 'payment'), amount: 119_500 },
      ],
      alloc,
      invoices,
    );
    expect(uses).toEqual([
      { kind: 'credit-memo', creditId: 'cm1', entries: [{ invoiceId: 'a', amount: 3_000 }] },
      {
        kind: 'payment',
        creditId: 'p7',
        entries: [
          { invoiceId: 'a', amount: 117_000 },
          { invoiceId: 'b', amount: 2_500 },
        ],
      },
    ]);
    expect(cash).toEqual({ a: 0, b: 2_500, c: 0 });
  });

  it('counts credits toward Amount to apply and lets credits alone settle invoices', () => {
    expect(paymentTotals(7_000, { a: 10_000 }, 3_000)).toEqual({
      amountToApply: 10_000,
      amountToCredit: 0,
      creditsUsed: 3_000,
    });
    expect(paymentProblems(0, { a: 3_000 }, invoices, 3_000)).toEqual([]);
  });

  it('refuses credits beyond the invoice payments and a short amount received', () => {
    expect(paymentProblems(0, { b: 2_000 }, invoices, 3_000).map((p) => p.field)).toEqual(['entries']);
    expect(paymentProblems(1_000, { a: 10_000 }, invoices, 3_000)).toEqual([
      {
        field: 'amount',
        message: 'The payments applied are more than the amount received plus the credits used.',
      },
    ]);
  });

  it('checks each Amount used against its open balance', () => {
    const cs = [credit('cm1', 3_000), credit('p7', 500, 'payment')];
    expect(creditProblems({ [creditKey(cs[0]!)]: 3_000 }, cs)).toEqual([]);
    expect(creditProblems({ [creditKey(cs[0]!)]: 3_001, [creditKey(cs[1]!)]: -1 }, cs)).toEqual([
      'Credit memo cm1: the amount used is more than its open balance.',
      'Payment p7: the amount used can’t be negative.',
    ]);
  });

  it('ticks a credit for its open balance, capped at what the open invoices can still take', () => {
    expect(creditToUse(credit('cm1', 3_000), 0, invoices)).toBe(3_000);
    expect(creditToUse(credit('cm1', 300_000), 0, invoices)).toBe(128_000);
    expect(creditToUse(credit('cm1', 3_000), 128_000, invoices)).toBe(0);
  });
});
