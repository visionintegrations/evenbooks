import { describe, expect, it } from 'vitest';
import {
  canonicalRate,
  formatTotals,
  homeCents,
  moneyIn,
  rateFromNumber,
  rateParts,
  totalsByCurrency,
} from './fx';

describe('homeCents (exact foreign → home, half away from zero)', () => {
  it('converts at a plain rate', () => {
    expect(homeCents(10000, '1.1')).toBe(11000);
    expect(homeCents(10000, '1')).toBe(10000);
  });

  it('rounds half away from zero, on both signs', () => {
    expect(homeCents(3333, '1.5')).toBe(5000); // 4999.5
    expect(homeCents(-3333, '1.5')).toBe(-5000);
    expect(homeCents(1, '0.5')).toBe(1); // 0.5
    expect(homeCents(1, '0.49')).toBe(0);
  });

  it('stays exact where a float product drifts', () => {
    // 1.005 × 100 cents = 100.5 → 101; the float 100 * 1.005 is 100.49999999999999.
    expect(homeCents(100, '1.005')).toBe(101);
    expect(homeCents(9999, '1.10001')).toBe(10999); // 99.99 × 1.10001 = 109.99 (10998.99999…)
    expect(homeCents(123456789, '1.234567891')).toBe(152415788); // 152415787.625…
  });

  it('handles nine decimals and large amounts', () => {
    expect(homeCents(100, '0.000000001')).toBe(0);
    expect(homeCents(999999999999, '1.000000001')).toBe(1000000000999);
  });

  it('refuses rates that are not plain positive decimals', () => {
    expect(homeCents(100, '')).toBeNull();
    expect(homeCents(100, '0')).toBeNull();
    expect(homeCents(100, '-1')).toBeNull();
    expect(homeCents(100, '1e3')).toBeNull();
    expect(homeCents(100, '1.0000000001')).toBeNull();
  });
});

describe('rateParts / rateFromNumber', () => {
  it('reads trailing zeros as insignificant', () => {
    expect(rateParts('1.1000000000')).toEqual({ units: 11n, scale: 1 });
    expect(rateParts('.5')).toEqual({ units: 5n, scale: 1 });
  });

  it('turns a feed number into a rate string of at most 9 decimals', () => {
    expect(rateFromNumber(1.0825)).toBe('1.0825');
    expect(rateFromNumber(0.0000123456789)).toBe('0.000012346');
    expect(rateFromNumber(2)).toBe('2');
    expect(rateFromNumber(0)).toBeNull();
    expect(rateFromNumber('x')).toBeNull();
  });
});

describe('realizedGainLossFrom (tolerant, exact)', async () => {
  const { realizedGainLossFrom } = await import('./fx');
  it('reads a decimal string in home currency', () => {
    expect(realizedGainLossFrom({ amount: '-1.00', currencyCode: 'usd' })).toEqual({
      amount: -100,
      currency: 'USD',
    });
    expect(realizedGainLossFrom({ amount: '0.8', currencyCode: 'USD' })).toEqual({
      amount: 80,
      currency: 'USD',
    });
  });
  it('gives null when the engine sends nothing usable', () => {
    expect(realizedGainLossFrom(undefined)).toBeNull();
    expect(realizedGainLossFrom(null)).toBeNull();
    expect(realizedGainLossFrom({ amount: 1.5, currencyCode: '' })).toBeNull();
    expect(realizedGainLossFrom({ amount: '1.234', currencyCode: 'USD' })).toBeNull();
  });
});

describe('totals per currency (Pay bills, payments)', () => {
  it('never adds cents of different currencies and shows each in its own currency', () => {
    const totals = totalsByCurrency([
      { currency: 'EUR', amount: 50_000 },
      { currency: 'USD', amount: 20_000 },
      { currency: 'eur', amount: 1_000 },
    ]);
    expect(totals).toEqual([
      { currency: 'EUR', amount: 51_000 },
      { currency: 'USD', amount: 20_000 },
    ]);
    expect(formatTotals(totals)).toBe('€510.00 and $200.00');
    expect(formatTotals([...totals, { currency: 'GBP', amount: 5 }])).toBe('€510.00, $200.00 and £0.05');
    expect(formatTotals([], 'EUR')).toBe('€0.00');
  });
  it('formats one amount in its currency, the default without a code, and survives an unknown code', () => {
    expect(moneyIn(40_000, 'EUR')).toBe('€400.00');
    expect(moneyIn(40_000)).toBe('$400.00');
    expect(moneyIn(40_000, 'NOT-A-CODE')).toBe('400.00 NOT-A-CODE');
  });
});

describe('canonicalRate (stored DECIMAL(19,9) rates)', () => {
  it('trims trailing and leading zeros as text, never through a float', () => {
    expect(canonicalRate('1.100000000')).toBe('1.1');
    expect(canonicalRate('2.000000000')).toBe('2');
    expect(canonicalRate('0012.50')).toBe('12.5');
    expect(canonicalRate('0.000123456')).toBe('0.000123456');
    expect(canonicalRate('1234567890.123456789')).toBe('1234567890.123456789');
    expect(canonicalRate(' 1.084512345 ')).toBe('1.084512345');
    expect(canonicalRate(1.1)).toBe('1.1');
    for (const bad of ['', 'abc', '-1', '1e3', '.']) expect(canonicalRate(bad)).toBeNull();
  });
});
