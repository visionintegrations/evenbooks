import { describe, expect, it } from 'vitest';
import type { BillPaymentBillLine } from '@/data/types';
import { billPaymentProblems, billPaymentTotal } from './bill-payment-edit';

const bill = (id: string, balance: number): BillPaymentBillLine => ({
  id,
  billNo: `B-${id}`,
  billDate: '2026-12-01',
  dueDate: '2026-12-31',
  total: balance,
  balance,
});

describe('bill payment edit rules', () => {
  const bills = [bill('1', 10_000), bill('2', 5_000)];

  it('totals only positive payments', () => {
    expect(billPaymentTotal({ '1': 4_000, '2': 1_050, '3': -5 })).toBe(5_050);
  });

  it('accepts payments up to each open balance', () => {
    expect(billPaymentProblems({ '1': 10_000, '2': 0 }, bills)).toEqual([]);
  });

  it('refuses more than the open balance, negatives and an empty payment', () => {
    expect(billPaymentProblems({ '1': 10_001 }, bills)).toEqual([
      'Bill B-1: payment is more than its open balance.',
    ]);
    expect(billPaymentProblems({ '1': -1, '2': 100 }, bills)).toEqual([
      'Bill B-1: payment can’t be negative.',
    ]);
    expect(billPaymentProblems({}, bills)).toEqual([
      'Pay at least one bill. To cancel the whole payment, void it instead.',
    ]);
  });
});
