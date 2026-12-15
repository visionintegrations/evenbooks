import { describe, expect, it } from 'vitest';
import type { BillPaymentSummary, BillSummary, ExpenseSummary } from '@/data/types';
import { vendorTransactions } from './VendorDetailPage';
import {
  emptyVendor,
  formToVendorInput,
  inSegment,
  suggestDisplayName,
  vendorActivity,
  vendorSchema,
  vendorToForm,
} from './vendor-schema';

const bill = (
  id: string,
  vendorId: string,
  dueDate: string,
  total: number,
  balance: number,
): BillSummary => ({
  id,
  billNo: `B${id}`,
  vendorId,
  vendorName: '',
  billDate: '2026-11-01',
  dueDate,
  total,
  balance,
  paid: total - balance,
  open: true,
});
const payment = (id: string, vendorId: string, paymentDate: string, amount: number): BillPaymentSummary => ({
  id,
  paymentNo: '',
  vendorId,
  vendorName: '',
  paymentDate,
  paymentAccountName: '',
  amount,
});

describe('vendor form', () => {
  it('requires a display name and a valid email', () => {
    const r = vendorSchema.safeParse({ ...emptyVendor(), email: 'nope' });
    expect(r.success).toBe(false);
    const paths = r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['displayName', 'email']));
  });

  it('rejects a negative or unparseable opening balance and needs its date', () => {
    const base = { ...emptyVendor(), displayName: 'Pine Ridge Supply' };
    expect(vendorSchema.safeParse({ ...base, openingBalance: '-5' }).success).toBe(false);
    expect(vendorSchema.safeParse({ ...base, openingBalance: 'abc' }).success).toBe(false);
    expect(vendorSchema.safeParse({ ...base, openingBalance: '10', openingBalanceAt: '' }).success).toBe(
      false,
    );
    expect(
      vendorSchema.safeParse({ ...base, openingBalance: '1,200.50', openingBalanceAt: '2026-12-01' }).success,
    ).toBe(true);
  });

  it('suggests the display name from company, else first + last', () => {
    expect(suggestDisplayName({ company: ' Harbor Paper ', firstName: 'A', lastName: 'B' })).toBe(
      'Harbor Paper',
    );
    expect(suggestDisplayName({ company: '', firstName: 'Ana', lastName: 'Ruiz' })).toBe('Ana Ruiz');
  });

  it('maps form values to the data-source input (trimmed, cents)', () => {
    const input = formToVendorInput({
      ...emptyVendor('USD', '2026-12-01'),
      displayName: ' Pine Ridge Supply ',
      accountNo: ' 77-1 ',
      billing: {
        line1: ' 1 Main ',
        line2: '',
        city: 'Springfield',
        state: 'IL',
        postcode: '62701',
        country: '',
      },
      openingBalance: '1,200.50',
    });
    expect(input).toMatchObject({
      displayName: 'Pine Ridge Supply',
      accountNo: '77-1',
      billing: { line1: '1 Main', city: 'Springfield' },
      openingBalance: 120050,
      openingBalanceAt: '2026-12-01',
    });
    expect(formToVendorInput({ ...emptyVendor(), displayName: 'X' }).openingBalance).toBeNull();
  });

  it('loads a saved vendor into the form', () => {
    const f = vendorToForm({
      id: '1',
      displayName: 'Pine Ridge Supply',
      mailingAddress: '',
      openBalance: 0,
      active: true,
      currency: 'USD',
      accountNo: 'A-1',
      billing: { line1: '1 Main', city: 'Springfield' },
    });
    expect(f.accountNo).toBe('A-1');
    expect(f.billing).toEqual({
      line1: '1 Main',
      line2: '',
      city: 'Springfield',
      state: '',
      postcode: '',
      country: '',
    });
  });
});

describe('vendor money bar', () => {
  const today = '2026-12-13';
  const bills = [
    bill('1', 'v1', '2026-12-01', 10_000, 10_000), // overdue
    bill('2', 'v1', '2026-12-30', 5_000, 2_000), // open, partly paid
    bill('3', 'v2', '2026-12-30', 4_000, 0), // paid
    { ...bill('4', 'v2', '2026-12-01', 3_000, 3_000), open: false }, // draft: ignored
  ];
  const payments = [payment('p1', 'v1', '2026-12-10', 3_000), payment('p2', 'v2', '2026-10-01', 4_000)];

  it('totals overdue, open (including overdue) and paid in the last 30 days', () => {
    const { total, byVendor } = vendorActivity(bills, payments, today);
    expect(total).toEqual({
      overdue: 10_000,
      overdueCount: 1,
      open: 12_000,
      openCount: 2,
      paid: 3_000,
      paidCount: 1,
    });
    expect(inSegment(byVendor.get('v1'), 'overdue')).toBe(true);
    expect(inSegment(byVendor.get('v2'), 'paid')).toBe(false);
    expect(inSegment(byVendor.get('v3'), 'open')).toBe(false);
  });

  it('adds foreign bills and payments to the home totals at their stored rates, leaving rate-less ones out', () => {
    const fx = { enabled: true, baseCurrency: 'USD', inUse: true, feedConfigured: false };
    const vendorCurrency = new Map([['v2', 'EUR']]);
    const fxBills = [
      bill('1', 'v1', '2026-12-01', 10_000, 10_000), // home, overdue
      { ...bill('5', 'v2', '2026-12-01', 20_000, 20_000), exchangeRate: '1.1' }, // EUR overdue: 220.00 home
      bill('6', 'v2', '2026-12-30', 5_000, 5_000), // EUR open, no rate: not converted
    ];
    const fxPayments = [
      payment('p1', 'v1', '2026-12-10', 3_000),
      { ...payment('p3', 'v2', '2026-12-11', 10_000), currency: 'EUR', exchangeRate: '1.15' },
    ];
    const { home, byVendor } = vendorActivity(fxBills, fxPayments, today, fx, vendorCurrency);
    expect(home.overdue).toEqual({ amount: 32_000, unconverted: 0 });
    expect(home.open).toEqual({ amount: 32_000, unconverted: 1 });
    expect(home.paid).toEqual({ amount: 14_500, unconverted: 0 });
    // A vendor's own figures stay in its currency (its page shows them so).
    expect(byVendor.get('v2')?.open).toBe(25_000);
    // Multi-currency off: home equals the plain sums.
    const off = vendorActivity(fxBills, fxPayments, today, { ...fx, enabled: false }, vendorCurrency);
    expect(off.home.open).toEqual({ amount: off.total.open, unconverted: 0 });
  });

  it('lists the vendor transactions newest first with bill status', () => {
    const expenses: ExpenseSummary[] = [
      {
        id: 'e1',
        paymentDate: '2026-12-12',
        refNo: 'R-1',
        payeeId: 'v1',
        payeeName: '',
        paymentAccountId: '',
        paymentAccountName: '',
        category: '',
        total: 500,
      },
    ];
    const rows = vendorTransactions('v1', bills, expenses, payments, today);
    expect(rows.map((r) => [r.type, r.status.label])).toEqual([
      ['Expense', 'Paid'],
      ['Bill Payment', 'Closed'],
      ['Bill', 'Overdue'],
      ['Bill', 'Partially paid'],
    ]);
    expect(rows.find((r) => r.type === 'Bill Payment')!.amount).toBe(-3_000);
  });
});
