import { describe, expect, it } from 'vitest';
import { paymentBody, invoiceBody } from '@/data/engine/invoices';
import { billBody, payBillsBody } from '@/data/engine/purchases';
import { estimateBody } from '@/data/engine/sales-docs';
import { creditMemoBody, salesReceiptBody } from '@/data/engine/sales-forms';
import { vendorCreditBody } from '@/data/engine/vendor-credits';
import type { Dimensions, ExchangeRate, FxSettings } from '@/data/types';
import { ApiError, parseApiError } from '@/lib/api/errors';
import {
  billPayableFrom,
  docFxFields,
  foreignCurrencies,
  fxInput,
  fxRateProblem,
  homeEquivalent,
  isForeign,
  linesWithRates,
  rateOnDate,
  storedRateText,
  type DocFx,
} from './doc-fx';
import { removeCurrencyMessage } from './fx-model';

const ON: FxSettings = { enabled: true, baseCurrency: 'USD', inUse: true };
const OFF: FxSettings = { enabled: false, baseCurrency: 'USD', inUse: false };
const rate = (currencyCode: string, date: string, r: string): ExchangeRate => ({
  id: `${currencyCode}${date}`,
  currencyCode,
  date,
  rate: r,
  source: 'manual',
});
const eur = (rateText: string): DocFx => ({ foreign: true, currency: 'EUR', home: 'USD', rateText });
const usd: DocFx = { foreign: false, currency: 'USD', home: 'USD', rateText: '' };
const DIMS: Dimensions = {
  classes: { enabled: false, categoryId: null, perTransaction: false, options: [] },
  locations: { enabled: false, categoryId: null, label: 'Location', options: [] },
};

describe('which documents are foreign', () => {
  it('needs multi-currency on and a contact currency other than home', () => {
    expect(isForeign(ON, 'EUR')).toBe(true);
    expect(isForeign(ON, 'usd')).toBe(false);
    expect(isForeign(ON, '')).toBe(false);
    expect(isForeign(OFF, 'EUR')).toBe(false);
    expect(isForeign(null, 'EUR')).toBe(false);
  });
});

describe('default rate (latest stored on or before the date)', () => {
  const rates = [
    rate('EUR', '2026-01-01', '1.1'),
    rate('EUR', '2026-03-01', '1.2'),
    rate('GBP', '2026-02-01', '1.3'),
  ];
  it('takes the newest rate not after the date', () => {
    expect(rateOnDate(rates, 'EUR', '2026-02-15')).toBe('1.1');
    expect(rateOnDate(rates, 'eur', '2026-03-01')).toBe('1.2');
    expect(rateOnDate(rates, 'EUR', '2026-12-31')).toBe('1.2');
  });
  it('is null before the first rate or for another currency', () => {
    expect(rateOnDate(rates, 'EUR', '2025-12-31')).toBeNull();
    expect(rateOnDate(rates, 'JPY', '2026-12-31')).toBeNull();
  });
});

describe('rate field and payload', () => {
  it('home documents send nothing and never block Save', () => {
    expect(fxInput(usd)).toEqual({});
    expect(fxRateProblem(usd)).toBeNull();
    expect(homeEquivalent(usd, 1000)).toBeNull();
  });
  it('foreign documents send the canonical rate string', () => {
    expect(fxInput(eur('1.10')).exchangeRate).toBe('1.1');
    expect(fxInput(eur(' 0.000123456 '))).toEqual({ exchangeRate: '0.000123456' });
  });
  it('a foreign document without a usable rate blocks Save', () => {
    expect(fxRateProblem(eur(''))).toBe('Enter the exchange rate for EUR.');
    expect(fxRateProblem(eur('0'))).toMatch(/greater than 0/);
    expect(fxRateProblem(eur('1.0000000001'))).toMatch(/9 decimal/);
    expect(fxInput(eur('abc'))).toEqual({});
  });
  it('shows the home equivalent exactly (half away from zero)', () => {
    expect(homeEquivalent(eur('1.10001'), 9999)).toBe(10999);
    expect(homeEquivalent(eur('1.5'), 3333)).toBe(5000);
  });
  it('reads the stored rate for edit mode', () => {
    expect(storedRateText(1.1)).toBe('1.1');
    expect(storedRateText('1.234567890')).toBe('1.23456789');
    // The engine's DECIMAL(19,9) text, trimmed as text; even past what can be typed (10 + 9 digits).
    expect(storedRateText('1.100000000')).toBe('1.1');
    expect(storedRateText('2.000000000')).toBe('2');
    expect(storedRateText('1234567890.123456789')).toBe('1234567890.123456789');
    expect(storedRateText(null)).toBe('');
    expect(storedRateText(0)).toBe('');
  });
  it('accepts an unchanged stored rate past the typing limits, but not an edited one', () => {
    const stored = storedRateText('1234567890.123456789');
    const edit = (rateText: string) => ({ ...eur(rateText), savedRate: stored });
    expect(fxRateProblem(edit(stored))).toBeNull();
    expect(fxInput(edit(stored))).toEqual({ exchangeRate: '1234567890.123456789' });
    // Changed by the user: the typing limits apply again.
    expect(fxRateProblem(edit('1234567890.12345678'))).toMatch(/digits in all/);
    expect(fxInput(edit('1234567890.12345678'))).toEqual({});
  });
});

describe('payloads: home unchanged, foreign adds exchange_rate', () => {
  const invoice = {
    customerId: '5',
    invoiceDate: '2026-12-01',
    dueDate: '2026-12-31',
    invoiceNo: '',
    poNumber: '',
    message: '',
    discount: null,
    lines: [{ productId: '1', description: 'Work', qty: 1, rate: 100, taxRateId: null }],
  };
  it('invoice', () => {
    const home = invoiceBody(invoice);
    expect(home).not.toHaveProperty('exchangeRate');
    expect(invoiceBody({ ...invoice, ...fxInput(usd) })).toEqual(home);
    expect(invoiceBody({ ...invoice, ...fxInput(eur('1.1')) })).toEqual({ ...home, exchangeRate: '1.1' });
  });
  it('estimate', () => {
    const est = {
      customerId: '5',
      estimateDate: '2026-12-01',
      expirationDate: '2026-12-31',
      estimateNo: '',
      message: '',
      memo: '',
      discount: null,
      lines: invoice.lines,
    };
    expect(estimateBody(est)).not.toHaveProperty('exchangeRate');
    expect(estimateBody({ ...est, exchangeRate: '1.2' }).exchangeRate).toBe('1.2');
  });
  it('sales receipt and credit memo', () => {
    const doc = {
      customerId: '5',
      date: '2026-12-01',
      number: '',
      lines: [],
      discount: null,
      message: '',
      memo: '',
      paymentMethod: null,
      classId: null,
      locationId: null,
    };
    const receipt = { ...doc, depositAccountId: '9', referenceNo: '' };
    expect(salesReceiptBody(receipt, DIMS)).not.toHaveProperty('exchangeRate');
    expect(salesReceiptBody({ ...receipt, exchangeRate: '1.3' }, DIMS).exchangeRate).toBe('1.3');
    expect(creditMemoBody(doc, DIMS)).not.toHaveProperty('exchangeRate');
    expect(creditMemoBody({ ...doc, exchangeRate: '1.3' }, DIMS).exchangeRate).toBe('1.3');
  });
  it('bill and vendor credit', () => {
    const bill = {
      vendorId: '7',
      billDate: '2026-12-01',
      dueDate: '2026-12-31',
      billNo: 'B-1',
      memo: '',
      locationId: null,
      categoryLines: [],
      itemLines: [],
    };
    expect(billBody(bill, DIMS)).not.toHaveProperty('exchangeRate');
    expect(billBody({ ...bill, exchangeRate: '1.15' }, DIMS).exchangeRate).toBe('1.15');
    const credit = {
      vendorId: '7',
      date: '2026-12-01',
      refNo: '',
      memo: '',
      locationId: null,
      categoryLines: [],
      itemLines: [],
    };
    expect(vendorCreditBody(credit, DIMS)).not.toHaveProperty('exchangeRate');
    expect(vendorCreditBody({ ...credit, exchangeRate: '1.15' }, DIMS).exchangeRate).toBe('1.15');
  });
  it('received payment sends the rate as a JSON number', () => {
    const pay = {
      customerId: '5',
      paymentDate: '2026-12-10',
      amount: 4000,
      referenceNo: '',
      depositAccountId: '9',
      memo: '',
      entries: [{ invoiceId: '1', amount: 4000 }],
    };
    expect(paymentBody(pay)).not.toHaveProperty('exchangeRate');
    expect(paymentBody({ ...pay, exchangeRate: '1.12' }).exchangeRate).toBe('1.12');
  });
});

describe('pay bills across currencies', () => {
  it('a home account pays every bill; a foreign account only its own currency', () => {
    expect(billPayableFrom('EUR', null, 'USD')).toBe(true);
    expect(billPayableFrom('', 'USD', 'USD')).toBe(true);
    expect(billPayableFrom('EUR', 'EUR', 'USD')).toBe(true);
    expect(billPayableFrom('GBP', 'EUR', 'USD')).toBe(false);
    expect(billPayableFrom('USD', 'EUR', 'USD')).toBe(false);
  });
  it('asks one rate per foreign currency', () => {
    expect(foreignCurrencies(['EUR', 'USD', 'eur', 'GBP', null], ON)).toEqual(['EUR', 'GBP']);
    expect(foreignCurrencies(['EUR'], OFF)).toEqual([]);
  });
  it('puts the rate on foreign vendors only, and on their payment body', () => {
    const lines = [
      { billId: '1', vendorId: 'v-eur', amount: 5000 },
      { billId: '2', vendorId: 'v-usd', amount: 2000 },
    ];
    const currencyOf = (l: { vendorId: string }) => (l.vendorId === 'v-eur' ? 'EUR' : 'USD');
    const withRates = linesWithRates(lines, currencyOf, { EUR: '1.08' }, ON);
    expect(withRates).toEqual([{ ...lines[0], exchangeRate: '1.08' }, lines[1]]);
    expect(linesWithRates(lines, currencyOf, { EUR: '1.08' }, OFF)).toEqual(lines);
    const body = payBillsBody({ paymentAccountId: '3', paymentDate: '2026-12-10', payments: withRates }) as {
      payments: Record<string, unknown>[];
    };
    expect(body.payments[0]!.exchangeRate).toBe('1.08');
    expect(body.payments[1]).not.toHaveProperty('exchangeRate');
  });
});

describe('removing a currency the engine refuses (#129)', () => {
  const err = (type: string, payload?: unknown) =>
    parseApiError(400, { errors: [{ type, ...(payload ? { payload } : {}) }] });
  it('names what still uses it', () => {
    expect(removeCurrencyMessage(err('CURRENCY_IN_USE', { usedBy: ['customers or vendors'] }), 'EUR')).toBe(
      'EUR can’t be removed while customers or vendors use it.',
    );
    expect(removeCurrencyMessage(err('CURRENCY_IN_USE', { usedBy: ['transactions'] }), 'GBP')).toBe(
      'GBP can’t be removed while transactions use it.',
    );
    expect(removeCurrencyMessage(err('CURRENCY_IN_USE'), 'CAD')).toBe(
      'CAD can’t be removed while customers, vendors, accounts or transactions use it.',
    );
  });
  it('explains the home currency', () => {
    expect(removeCurrencyMessage(err('CANNOT_DELETE_BASE_CURRENCY'), 'USD')).toBe(
      'USD is your home currency, so it stays in the list.',
    );
  });
  it('falls back to the general message', () => {
    expect(removeCurrencyMessage(new ApiError('Nope.', 500), 'EUR')).toBe('Nope.');
  });
});

describe('docFxFields (slice 4 lists)', () => {
  it('keeps only the keys the engine sent, the rate as canonical text', () => {
    expect(docFxFields({ currencyCode: 'eur', exchangeRate: '1.100000000' })).toEqual({
      currency: 'EUR',
      exchangeRate: '1.1',
    });
    expect(docFxFields({ exchangeRate: 1.25 })).toEqual({ exchangeRate: '1.25' });
    expect(docFxFields({})).toEqual({});
    expect(docFxFields({ currencyCode: null, exchangeRate: null })).toEqual({});
  });
});
