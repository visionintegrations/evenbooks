import { describe, expect, it } from 'vitest';
import type { Currency, ExchangeRate } from '@/data/types';
import {
  accountTakesCurrency,
  addableCurrencies,
  canRemoveCurrency,
  currenciesInUse,
  describeCurrency,
  latestRates,
  parseRate,
  rateLabel,
  ratesFor,
  showCurrencyPicker,
  sortCurrencies,
} from './fx-model';

const rate = (id: string, currencyCode: string, date: string, r = '1.1'): ExchangeRate => ({
  id,
  currencyCode,
  date,
  rate: r,
  source: 'manual',
});
const cur = (code: string, isHome = false): Currency => ({ code, name: code, sign: '', isHome });

describe('parseRate', () => {
  it('accepts positive decimals with up to 9 places and returns a canonical string', () => {
    expect(parseRate('1.10')).toEqual({ rate: '1.1' });
    expect(parseRate(' 0.000123456 ')).toEqual({ rate: '0.000123456' });
    expect(parseRate('.5')).toEqual({ rate: '0.5' });
    expect(parseRate('0012')).toEqual({ rate: '12' });
    expect(parseRate('1.123456789')).toEqual({ rate: '1.123456789' });
    // Trailing zeros past the ninth place don't count.
    expect(parseRate('1.1000000000')).toEqual({ rate: '1.1' });
    // Large rates (IDR, VND homes) stay exact: no float on the way.
    expect(parseRate('16234.987654321')).toEqual({ rate: '16234.987654321' });
  });

  it('refuses blanks, zero, signs, exponents, commas and a tenth decimal', () => {
    for (const bad of ['', '0', '0.000', '-1', '+1', '1e3', '1,10', 'abc', '.', '1.2.3']) {
      expect(parseRate(bad)).toHaveProperty('error');
    }
    expect(parseRate('1.1234567891')).toEqual({ error: 'Use at most 9 decimal places' });
    expect(parseRate('0')).toEqual({ error: 'The rate must be greater than 0' });
  });

  it('caps the rate at 10 digits before the point and 15 in all, so Number(rate) is exact', () => {
    expect(parseRate('1234567890.5')).toEqual({ rate: '1234567890.5' });
    expect(parseRate('0001234567890')).toEqual({ rate: '1234567890' });
    expect(parseRate('12345678901')).toEqual({ error: 'Use at most 10 digits before the decimal point' });
    expect(parseRate('1234567890.123456')).toEqual({ error: 'Use at most 15 digits in all' });
    // Leading zeros after the point are not significant.
    expect(parseRate('0.000123456')).toEqual({ rate: '0.000123456' });
    for (const ok of ['16234.987654321', '1234567890.12345', '0.123456789', '99999.123456789']) {
      const parsed = parseRate(ok);
      expect('rate' in parsed && String(Number(parsed.rate))).toBe(ok);
    }
  });
});

describe('rates and currencies', () => {
  it('labels a rate', () => {
    expect(rateLabel('EUR', '1.1', 'USD')).toBe('1 EUR = 1.1 USD');
  });

  it('finds the newest rate per currency and sorts a history newest first', () => {
    const rows = [
      rate('1', 'EUR', '2026-01-01', '1.05'),
      rate('2', 'EUR', '2026-03-01', '1.09'),
      rate('3', 'GBP', '2026-02-01', '1.27'),
      rate('4', 'EUR', '2026-02-01', '1.07'),
    ];
    const latest = latestRates(rows);
    expect(latest.get('EUR')?.rate).toBe('1.09');
    expect(latest.get('GBP')?.rate).toBe('1.27');
    expect(ratesFor(rows, 'EUR').map((r) => r.id)).toEqual(['2', '4', '1']);
  });

  it('puts the home currency first, then by code', () => {
    expect(sortCurrencies([cur('GBP'), cur('USD', true), cur('CAD')]).map((c) => c.code)).toEqual([
      'USD',
      'CAD',
      'GBP',
    ]);
  });

  it('never removes the home currency or one a contact or account uses', () => {
    const used = currenciesInUse([[{ currency: 'eur' }], [{ currency: null }], [{ currency: 'USD' }]]);
    expect([...used].sort()).toEqual(['EUR', 'USD']);
    expect(canRemoveCurrency(cur('USD', true), new Set())).toBe(false);
    expect(canRemoveCurrency(cur('EUR'), used)).toBe(false);
    expect(canRemoveCurrency(cur('GBP'), used)).toBe(true);
    // A currency with stored rates stays too.
    const withRates = currenciesInUse([[], [{ currency: 'GBP' }]]);
    expect(canRemoveCurrency(cur('GBP'), withRates)).toBe(false);
  });

  it('offers ISO currencies not yet in the list, with a name and symbol', () => {
    const list = addableCurrencies([cur('USD', true), cur('EUR')]);
    const codes = list.map((c) => c.code);
    expect(codes).not.toContain('EUR');
    expect(codes).toContain('JPY');
    expect(codes).toEqual([...codes].sort());
    expect(describeCurrency('eur')).toMatchObject({ code: 'EUR', name: 'Euro', sign: '€' });
  });

  it('shows the picker only with multi-currency on; only cash, bank and card accounts take a currency', () => {
    expect(showCurrencyPicker({ enabled: true, baseCurrency: 'USD', inUse: false })).toBe(true);
    expect(showCurrencyPicker({ enabled: false, baseCurrency: 'USD', inUse: false })).toBe(false);
    expect(showCurrencyPicker(null)).toBe(false);
    expect(
      ['cash', 'bank', 'credit-card', 'expense', 'accounts-receivable'].map(accountTakesCurrency),
    ).toEqual([true, true, true, false, false]);
  });
});
