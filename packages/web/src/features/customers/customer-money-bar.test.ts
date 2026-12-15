import { describe, expect, it } from 'vitest';
import type { Customer, FxSettings, InvoiceSummary, PaymentSummary } from '@/data/types';
import { customerMoneyBar, hasForeignCustomer } from './customer-money-bar';

const ON: FxSettings = { enabled: true, baseCurrency: 'USD', inUse: true, feedConfigured: false };
const TODAY = '2026-12-15';

const customer = (id: string, currency: string, open: number, overdue: number): Customer => ({
  id,
  displayName: id,
  billingAddress: '',
  openBalance: open,
  overdueBalance: overdue,
  estimates: 0,
  unbilled: 0,
  recentlyPaid: 0,
  active: true,
  currency,
});
const invoice = (over: Partial<InvoiceSummary>): InvoiceSummary => ({
  id: '1',
  invoiceNo: '1',
  customerId: 'eur',
  customerName: '',
  invoiceDate: '2026-11-01',
  dueDate: '2026-12-31',
  total: 0,
  balance: 0,
  paid: 0,
  delivered: true,
  ...over,
});
const payment = (over: Partial<PaymentSummary>): PaymentSummary => ({
  id: 'p',
  paymentNo: 'p',
  customerId: 'eur',
  paymentDate: '2026-12-10',
  amount: 0,
  ...over,
});

describe('customers money bar in home currency (M8-FX slice 4)', () => {
  const customers = [customer('usd', 'USD', 10_000, 4_000), customer('eur', 'EUR', 90_000, 60_000)];
  const invoices = [
    invoice({ id: '1', balance: 60_000, dueDate: '2026-12-01', exchangeRate: '1.2' }), // overdue: 720.00
    invoice({ id: '2', balance: 25_000, exchangeRate: '1.1' }), // open: 275.00
    invoice({ id: '3', balance: 5_000 }), // no rate: not converted
    invoice({ id: '4', balance: 7_000, delivered: false, exchangeRate: '1.1' }), // draft: ignored
    invoice({ id: '5', customerId: 'usd', balance: 99_999 }), // home: comes from the customer balance
  ];
  const payments = [
    payment({ id: 'a', amount: 10_000, exchangeRate: '1.2' }), // 120.00
    payment({ id: 'b', amount: 1_000 }), // no rate
    payment({ id: 'c', customerId: 'usd', amount: 3_000 }),
    payment({ id: 'd', customerId: 'usd', amount: 3_000, paymentDate: '2026-10-01' }), // too old
  ];

  it('converts foreign invoices and payments at their stored rates and counts the ones without a rate', () => {
    const bar = customerMoneyBar(customers, invoices, payments, ON, TODAY);
    expect(bar.overdue).toEqual({ amount: 4_000 + 72_000, unconverted: 0 });
    expect(bar.open).toEqual({ amount: 10_000 + 72_000 + 27_500, unconverted: 1 });
    expect(bar.paid).toEqual({ amount: 12_000 + 3_000, unconverted: 1 });
    expect(hasForeignCustomer(customers, ON)).toBe(true);
  });

  it('adds the customer balances as before with multi-currency off', () => {
    const off = { ...ON, enabled: false };
    const bar = customerMoneyBar(customers, [], payments, off, TODAY);
    expect(bar.open).toEqual({ amount: 100_000, unconverted: 0 });
    expect(bar.overdue).toEqual({ amount: 64_000, unconverted: 0 });
    expect(bar.paid).toEqual({ amount: 14_000, unconverted: 0 });
    expect(hasForeignCustomer(customers, off)).toBe(false);
  });
});
