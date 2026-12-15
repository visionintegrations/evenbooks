import { describe, expect, it } from 'vitest';
import type { BillSummary, FxSettings } from '@/data/types';
import { billSegments } from './bill-segments';

const bill = (over: Partial<BillSummary>): BillSummary => ({
  id: '1',
  billNo: 'B-1',
  vendorId: 'v1',
  vendorName: 'Alder Supply',
  billDate: '2026-11-01',
  dueDate: '2026-12-01',
  total: 10000,
  balance: 10000,
  paid: 0,
  open: true,
  ...over,
});

describe('billSegments', () => {
  const today = '2026-12-14';
  const bills = [
    bill({ id: '1', balance: 10000, currency: 'EUR', exchangeRate: '1.2' }), // overdue 120.00
    bill({ id: '2', balance: 500, currency: 'USD' }), // overdue, home
    bill({ id: '3', dueDate: '2026-12-31', balance: 3333, currency: 'EUR', exchangeRate: '1.5' }), // 50.00
    bill({ id: '4', dueDate: '2026-12-31', balance: 800, currency: 'GBP' }), // no rate: left out
    bill({ id: '5', total: 4000, balance: 0, currency: 'EUR', exchangeRate: '1.25' }), // paid 50.00
  ];

  it('adds foreign bills in home currency at their stored rates (multi-currency on)', () => {
    const fx: FxSettings = { enabled: true, baseCurrency: 'USD', inUse: true, feedConfigured: false };
    expect(billSegments(bills, today, fx).map((s) => [s.id, s.amount, s.count, s.unconverted])).toEqual([
      ['overdue', 12000 + 500, 2, 0],
      ['open', 5000, 2, 1],
      ['paid', 5000, 1, 0],
    ]);
  });

  it('adds the amounts as they are with multi-currency off', () => {
    expect(billSegments(bills, today, null).map((s) => [s.id, s.amount, s.count])).toEqual([
      ['overdue', 10500, 2],
      ['open', 4133, 2],
      ['paid', 4000, 1],
    ]);
  });
});
