import { describe, expect, it } from 'vitest';
import type { InvoiceSummary } from '@/data/types';
import { invoiceSegments, isInvoiceSegment } from './invoice-segments';

const inv = (over: Partial<InvoiceSummary>): InvoiceSummary => ({
  id: '1',
  invoiceNo: '1001',
  customerId: 'c1',
  customerName: 'Pine Cafe',
  invoiceDate: '2026-11-01',
  dueDate: '2026-12-01',
  total: 10000,
  balance: 10000,
  paid: 0,
  delivered: true,
  ...over,
});

describe('invoiceSegments', () => {
  it('splits open balances by due date and counts paid invoices by total', () => {
    const today = '2026-12-14';
    const segs = invoiceSegments(
      [
        inv({ id: '1', dueDate: '2026-12-01', balance: 10000 }),
        // Partly paid and overdue: only the open balance counts.
        inv({ id: '2', dueDate: '2026-12-13', total: 5000, balance: 2000, paid: 3000 }),
        // Due today is not overdue.
        inv({ id: '3', dueDate: '2026-12-14', total: 700, balance: 700 }),
        inv({ id: '4', total: 4000, balance: 0, paid: 4000 }),
        // A voided invoice has a zero total and balance: in no segment.
        inv({ id: '5', total: 0, balance: 0 }),
      ],
      today,
    );
    expect(segs.map((s) => [s.id, s.amount, s.count])).toEqual([
      ['overdue', 12000, 2],
      ['notDue', 700, 1],
      ['paid', 4000, 1],
    ]);
  });

  it('accepts only known segment names from the URL', () => {
    expect(isInvoiceSegment('overdue')).toBe(true);
    expect(isInvoiceSegment('everything')).toBe(false);
    expect(isInvoiceSegment(undefined)).toBe(false);
  });
});
