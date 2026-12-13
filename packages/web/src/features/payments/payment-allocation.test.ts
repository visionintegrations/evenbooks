import { describe, expect, it } from 'vitest';
import type { OpenInvoice } from '@/data/types';
import { autoApply, paymentProblems, paymentTotals, toggleRow } from './payment-allocation';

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
