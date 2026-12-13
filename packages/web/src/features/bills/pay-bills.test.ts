import { describe, expect, it } from 'vitest';
import type { BillSummary } from '@/data/types';
import {
  billStatus,
  groupByVendor,
  openBillsOrder,
  payBillsProblems,
  paymentLines,
  selectAll,
  toggleBill,
  totalPayment,
} from './pay-bills';

const bill = (id: string, vendorId: string, balance: number, dueDate = '2026-12-31'): BillSummary => ({
  id,
  billNo: `B-${id}`,
  vendorId,
  vendorName: `Vendor ${vendorId}`,
  billDate: '2026-12-01',
  dueDate,
  total: balance,
  balance,
  paid: 0,
  open: true,
});

const bills = [bill('1', 'v1', 10_000), bill('2', 'v2', 2_550), bill('3', 'v1', 1)];

describe('pay bills', () => {
  it('ticking fills the open balance; unticking clears it', () => {
    const a = toggleBill({}, bills[1]!, true);
    expect(a).toEqual({ '2': 2_550 });
    expect(toggleBill(a, bills[1]!, false)).toEqual({ '2': 0 });
  });

  it('totals in integer cents', () => {
    expect(totalPayment(selectAll(bills, true))).toBe(12_551);
    expect(totalPayment(selectAll(bills, false))).toBe(0);
  });

  it('blocks overpaying, negative payments and an empty selection', () => {
    expect(payBillsProblems({ '1': 10_001 }, bills)).toEqual([
      'Bill B-1: the payment is more than its open balance.',
    ]);
    expect(payBillsProblems({ '1': -1 }, bills)).toEqual(['Bill B-1: the payment can’t be negative.']);
    expect(payBillsProblems({}, bills)).toEqual(['Select at least one bill to pay.']);
    expect(payBillsProblems({ '1': 5_000 }, bills)).toEqual([]);
  });

  it('groups payments by vendor with amount = sum of its bills', () => {
    const lines = paymentLines({ '1': 5_000, '2': 2_550, '3': 1 }, bills);
    expect(groupByVendor(lines)).toEqual([
      {
        vendorId: 'v1',
        amount: 5_001,
        lines: [
          { billId: '1', vendorId: 'v1', amount: 5_000 },
          { billId: '3', vendorId: 'v1', amount: 1 },
        ],
      },
      { vendorId: 'v2', amount: 2_550, lines: [{ billId: '2', vendorId: 'v2', amount: 2_550 }] },
    ]);
  });

  it('sorts oldest due first', () => {
    const sorted = [bill('a', 'v', 1, '2026-12-20'), bill('b', 'v', 1, '2026-11-01')].sort(openBillsOrder);
    expect(sorted.map((b) => b.id)).toEqual(['b', 'a']);
  });
});

describe('billStatus', () => {
  const b = (over: Partial<BillSummary>): BillSummary => ({ ...bill('1', 'v', 1000, '2026-12-20'), ...over });
  it('labels paid, overdue, partially paid and due bills', () => {
    expect(billStatus(b({ balance: 0 }), '2026-12-12').label).toBe('Paid');
    expect(billStatus(b({}), '2026-12-21').label).toBe('Overdue 1 day');
    expect(billStatus(b({ paid: 100, balance: 900 }), '2026-12-12').label).toBe('Partially paid');
    expect(billStatus(b({}), '2026-12-20').label).toBe('Due today');
    expect(billStatus(b({}), '2026-12-12').label).toBe('Due in 8 days');
  });
});
