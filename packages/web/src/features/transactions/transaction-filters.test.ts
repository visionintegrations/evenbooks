import { describe, expect, it } from 'vitest';
import type { BillSummary, InvoiceSummary } from '@/data/types';
import {
  billPaymentRow,
  billRow,
  expenseRow,
  filterTransactions,
  inSalesSegment,
  invoiceRow,
  NO_FILTER,
  paymentRow,
  rangeStart,
  salesMoneyBar,
} from './transaction-filters';

const TODAY = '2026-12-13';

const inv = (id: string, extra: Partial<InvoiceSummary>): InvoiceSummary => ({
  id,
  invoiceNo: id,
  customerId: 'c1',
  customerName: 'Cove Kite Shop',
  invoiceDate: '2026-12-01',
  dueDate: '2026-12-31',
  total: 10_000,
  balance: 10_000,
  paid: 0,
  delivered: true,
  ...extra,
});

const bill = (id: string, extra: Partial<BillSummary>): BillSummary => ({
  id,
  billNo: `B-${id}`,
  vendorId: 'v1',
  vendorName: 'Pine Ridge Supply',
  billDate: '2026-12-01',
  dueDate: '2026-12-31',
  total: 5_000,
  balance: 5_000,
  paid: 0,
  open: true,
  ...extra,
});

describe('transaction rows', () => {
  it('invoice status keys: open, overdue, paid', () => {
    expect(invoiceRow(inv('1', {}), TODAY).status.key).toBe('open');
    expect(invoiceRow(inv('2', { dueDate: '2026-12-10' }), TODAY).status).toMatchObject({
      key: 'overdue',
      label: 'Overdue 3 days',
    });
    const paid = invoiceRow(inv('3', { balance: 0, paid: 10_000 }), TODAY);
    expect(paid.status).toMatchObject({ key: 'paid', label: 'Paid' });
    expect(paid.link).toEqual({ to: '/invoices/$id', id: '3' });
  });

  it('payments take the customer name and open the customer page', () => {
    const r = paymentRow(
      { id: 'p1', paymentNo: 'PAY-1', customerId: 'c1', paymentDate: '2026-12-05', amount: 2_500 },
      new Map([['c1', 'Cove Kite Shop']]),
    );
    expect(r).toMatchObject({
      type: 'Payment',
      contactName: 'Cove Kite Shop',
      status: { key: 'paid', label: 'Closed' },
      link: { to: '/payments/$id', id: 'p1' },
    });
  });

  it('bill status: open, partially paid, overdue, paid; bill payment opens its form', () => {
    expect(billRow(bill('1', {}), TODAY).status.label).toBe('Open');
    expect(billRow(bill('2', { paid: 1_000, balance: 4_000 }), TODAY).status).toMatchObject({
      key: 'open',
      label: 'Partially paid',
    });
    expect(billRow(bill('3', { dueDate: '2026-12-01' }), TODAY).status.key).toBe('overdue');
    expect(billRow(bill('4', { balance: 0, paid: 5_000 }), TODAY).status.key).toBe('paid');
    expect(
      billPaymentRow({
        id: '9',
        paymentNo: '',
        vendorId: 'v1',
        vendorName: 'Pine Ridge Supply',
        paymentDate: '2026-12-02',
        paymentAccountName: 'Bank Account',
        amount: 1_000,
      }).link,
    ).toEqual({ to: '/bill-payments/$id', id: '9' });
  });
});

describe('filters', () => {
  const rows = [
    invoiceRow(inv('1', { invoiceDate: '2026-12-12' }), TODAY),
    invoiceRow(inv('2', { invoiceDate: '2026-01-05', dueDate: '2026-02-04' }), TODAY),
    invoiceRow(inv('3', { invoiceDate: '2026-12-10', balance: 0, paid: 10_000, customerId: 'c2' }), TODAY),
    expenseRow({
      id: 'e1',
      paymentDate: '2025-11-01',
      refNo: 'R-77',
      payeeId: 'v1',
      payeeName: 'Pine Ridge Supply',
      paymentAccountId: 'b',
      paymentAccountName: 'Bank',
      category: '-Split-',
      total: 12_496,
    }),
  ];

  it('date ranges end today', () => {
    expect(rangeStart('all', TODAY)).toBeNull();
    expect(rangeStart('today', TODAY)).toBe(TODAY);
    expect(rangeStart('this-month', TODAY)).toBe('2026-12-01');
    expect(rangeStart('last-30', TODAY)).toBe('2026-11-13');
    expect(rangeStart('this-year', TODAY)).toBe('2026-01-01');
    expect(rangeStart('last-365', TODAY)).toBe('2025-12-13');
  });

  it('sorts newest first and filters by type, status, date, contact and search', () => {
    const f = (patch: Partial<typeof NO_FILTER>) =>
      filterTransactions(rows, { ...NO_FILTER, ...patch }, TODAY).map((r) => r.id);
    expect(f({})).toEqual(['1', '3', '2', 'e1']);
    expect(f({ kinds: ['expense'] })).toEqual(['e1']);
    expect(f({ status: 'overdue' })).toEqual(['2']);
    expect(f({ status: 'paid', kinds: ['invoice'] })).toEqual(['3']);
    expect(f({ date: 'this-month' })).toEqual(['1', '3']);
    expect(f({ date: 'last-365' })).toEqual(['1', '3', '2']);
    expect(f({ contactId: 'c2' })).toEqual(['3']);
    expect(f({ search: 'split' })).toEqual(['e1']);
    expect(f({ search: 'r-77' })).toEqual(['e1']);
  });

  it('money bar: overdue and open balances, paid in the last 30 days', () => {
    expect(salesMoneyBar(rows, TODAY)).toEqual({
      overdue: { amount: 10_000, count: 1 },
      open: { amount: 10_000, count: 1 },
      paid: { amount: 10_000, count: 1 },
    });
    expect(rows.filter((r) => inSalesSegment(r, 'paid', TODAY)).map((r) => r.id)).toEqual(['3']);
    const old = invoiceRow(inv('4', { invoiceDate: '2026-10-01', balance: 0, paid: 10_000 }), TODAY);
    expect(inSalesSegment(old, 'paid', TODAY)).toBe(false);
  });
});
