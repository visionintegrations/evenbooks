import { describe, expect, it } from 'vitest';
import type { FxSettings, InvoiceSummary } from '@/data/types';
import {
  billRow,
  expenseRow,
  invoiceRow,
  paymentRow,
  purchaseOrderRow,
  salesMoneyBar,
} from './transaction-filters';
import {
  contactAmountText,
  currencyByContact,
  homeAmount,
  homeAt,
  homeBalance,
  showFx,
  txnFx,
  withFx,
} from './txn-fx';

const ON: FxSettings = { enabled: true, baseCurrency: 'USD', inUse: true, feedConfigured: false };
const OFF: FxSettings = { ...ON, enabled: false };
const TODAY = '2026-12-15';

const invoice = (over: Partial<InvoiceSummary> = {}): InvoiceSummary => ({
  id: '1',
  invoiceNo: '1001',
  customerId: 'c-eur',
  customerName: 'Konditorei Abendrot',
  invoiceDate: '2026-12-01',
  dueDate: '2026-12-31',
  total: 100000,
  balance: 60000,
  paid: 40000,
  delivered: true,
  ...over,
});

const contacts = currencyByContact([
  { id: 'c-eur', currency: 'eur' },
  { id: 'c-usd', currency: 'USD' },
  { id: 'c-none' },
]);

describe('foreign amounts on list rows (M8-FX slice 4)', () => {
  it('converts a foreign invoice at its stored rate, amount and open balance', () => {
    const row = invoiceRow(invoice({ currency: 'EUR', exchangeRate: '1.2' }), TODAY);
    expect(txnFx(row, ON, contacts)).toEqual({
      currency: 'EUR',
      rate: '1.2',
      home: 120000,
      homeBalance: 72000,
    });
  });

  it('takes the contact’s currency when the document has none, and rounds like the engine', () => {
    // 333.33 EUR × 1.5 = 499.995 → 500.00 (half away from zero).
    const row = invoiceRow(invoice({ total: 33333, balance: 33333, exchangeRate: '1.5' }), TODAY);
    expect(txnFx(row, ON, contacts)?.home).toBe(50000);
  });

  it('keeps a negative amount negative (a received payment on the customer list)', () => {
    const row = paymentRow(
      {
        id: 'p1',
        paymentNo: 'P1',
        customerId: 'c-eur',
        paymentDate: '2026-12-05',
        amount: 40000,
        exchangeRate: '1.25',
      },
      new Map(),
    );
    expect(homeAt(-row.amount, row.doc?.exchangeRate)).toBe(-50000);
    expect(txnFx(row, ON, contacts)?.home).toBe(50000);
  });

  it('has no home figure (null, never a guess) when no rate was sent', () => {
    const row = invoiceRow(invoice({ currency: 'EUR' }), TODAY);
    const fx = txnFx(row, ON, contacts);
    expect(fx).toEqual({ currency: 'EUR', rate: null, home: null, homeBalance: null });
    expect(homeAmount({ ...row, fx: fx! })).toBeNull();
  });

  it('leaves home rows alone: home currency, unknown contact, or multi-currency off', () => {
    const home = invoiceRow(invoice({ customerId: 'c-usd', exchangeRate: '1' }), TODAY);
    const unknown = invoiceRow(invoice({ customerId: 'c-none' }), TODAY);
    expect(txnFx(home, ON, contacts)).toBeNull();
    expect(txnFx(unknown, ON, contacts)).toBeNull();
    const foreign = invoiceRow(invoice({ currency: 'EUR', exchangeRate: '1.2' }), TODAY);
    expect(txnFx(foreign, OFF, contacts)).toBeNull();
    expect(txnFx(foreign, null, contacts)).toBeNull();
    expect(homeAmount(home)).toBe(100000);
    expect(homeBalance(home)).toBe(60000);
  });

  it('withFx hands back the very same rows when nothing is foreign (screens unchanged)', () => {
    const rows = [invoiceRow(invoice({ customerId: 'c-usd' }), TODAY)];
    expect(withFx(rows, ON, contacts)).toBe(rows);
    const foreign = [invoiceRow(invoice({ currency: 'EUR', exchangeRate: '1.2' }), TODAY)];
    expect(withFx(foreign, OFF, contacts)).toBe(foreign);
    expect(showFx(foreign, OFF)).toBe(false);
    expect(showFx(rows, ON)).toBe(false);
  });

  it('withFx marks only the foreign rows and turns the extra columns on', () => {
    const rows = [
      invoiceRow(invoice({ id: '1', customerId: 'c-usd' }), TODAY),
      invoiceRow(invoice({ id: '2', currency: 'EUR', exchangeRate: '1.2' }), TODAY),
    ];
    const out = withFx(rows, ON, contacts);
    expect(out[0]).toBe(rows[0]);
    expect(out[1]!.fx?.home).toBe(120000);
    expect(showFx(out, ON)).toBe(true);
  });

  it('adds foreign invoices to the money bar at their home equivalent, never in their own units', () => {
    const rows = withFx(
      [
        invoiceRow(invoice({ id: '1', customerId: 'c-usd', balance: 10000, total: 10000 }), TODAY),
        invoiceRow(invoice({ id: '2', currency: 'EUR', exchangeRate: '1.2' }), TODAY),
      ],
      ON,
      contacts,
    );
    // 100.00 USD + 600.00 EUR × 1.2 = 820.00 USD open.
    expect(salesMoneyBar(rows, TODAY).open).toEqual({ amount: 82000, count: 2, unconverted: 0 });
  });

  it('leaves a foreign invoice without a stored rate out of the money bar and counts it as not converted', () => {
    const rows = withFx(
      [
        invoiceRow(invoice({ id: '1', customerId: 'c-usd', balance: 10000, total: 10000 }), TODAY),
        invoiceRow(invoice({ id: '2', currency: 'EUR' }), TODAY),
      ],
      ON,
      contacts,
    );
    expect(salesMoneyBar(rows, TODAY).open).toEqual({ amount: 10000, count: 2, unconverted: 1 });
  });

  it('never takes a foreign vendor’s currency for an expense or a purchase order (paid or ordered in home)', () => {
    const vendors = currencyByContact([{ id: 'v-eur', currency: 'EUR' }]);
    const expense = expenseRow({
      id: 'e1',
      paymentDate: '2026-12-01',
      refNo: '',
      payeeId: 'v-eur',
      payeeName: 'Euro Vendor',
      paymentAccountId: 'bank',
      paymentAccountName: 'Checking',
      category: 'Supplies',
      total: 10000,
    });
    expect(txnFx(expense, ON, vendors)).toBeNull();
    expect(withFx([expense], ON, vendors)[0]).toBe(expense);
    const po = {
      id: 'po1',
      poNumber: 'PO-1',
      vendorId: 'v-eur',
      vendorName: 'Euro Vendor',
      poDate: '2026-12-01',
      total: 10000,
      status: 'open' as const,
      currencyCode: '',
    };
    expect(txnFx(purchaseOrderRow(po), ON, vendors)).toBeNull();
    // Its own currency still counts (no stored rate: no home figure).
    expect(txnFx(purchaseOrderRow({ ...po, currencyCode: 'eur' }), ON, vendors)).toEqual({
      currency: 'EUR',
      rate: null,
      home: null,
      homeBalance: null,
    });
    // A bill from the same vendor still takes the vendor's currency.
    const bill = billRow(
      {
        id: 'b1',
        billNo: 'B1',
        vendorId: 'v-eur',
        vendorName: 'Euro Vendor',
        billDate: '2026-12-01',
        dueDate: '2026-12-31',
        total: 10000,
        balance: 10000,
        paid: 0,
        open: true,
        exchangeRate: '1.1',
      },
      TODAY,
    );
    expect(txnFx(bill, ON, vendors)).toMatchObject({ currency: 'EUR', home: 11000 });
  });

  it('formats a contact balance in its own currency only when it is foreign', () => {
    expect(contactAmountText(60000, 'EUR', ON)).toBe('600.00 EUR');
    expect(contactAmountText(60000, 'USD', ON)).toBe('$600.00');
    expect(contactAmountText(60000, 'EUR', OFF)).toBe('$600.00');
  });
});
