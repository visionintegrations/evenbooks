import { describe, expect, it } from 'vitest';
import type { DelayedTxn } from '@/data/sales-docs';
import { creditsExceed, delayedLineCents, pickedRows, pickedTotal, signedTotal } from './delayed-lines';

const txn = (id: string, type: 'charge' | 'credit', total: number): DelayedTxn => ({
  id,
  type,
  customerId: '1',
  date: '2026-12-13',
  number: id,
  memo: '',
  total,
  status: 'open',
  invoiceId: null,
  lines: [{ productId: '9', description: `${type} ${id}`, qty: 1, rate: total / 100, amount: total }],
});

describe('delayed lines', () => {
  it('computes line cents half away from zero', () => {
    expect(delayedLineCents(2, 50)).toBe(10_000);
    expect(delayedLineCents(3, 0.125)).toBe(38);
    expect(delayedLineCents(1, 0.07)).toBe(7);
  });

  it('adds charges and subtracts credits on the invoice', () => {
    const picked = [txn('1', 'charge', 11_250), txn('2', 'credit', 3_000)];
    expect(signedTotal(picked[1]!)).toBe(-3_000);
    expect(pickedTotal(picked)).toBe(8_250);
    expect(pickedRows(picked).map((r) => r.amount)).toEqual([11_250, -3_000]);
    expect(pickedRows(picked)[1]!.label).toBe('Delayed credit 2');
  });

  it('flags credits larger than the invoice', () => {
    expect(creditsExceed(2_000, [txn('2', 'credit', 3_000)])).toBe(true);
    expect(creditsExceed(5_000, [txn('2', 'credit', 3_000)])).toBe(false);
  });
});
