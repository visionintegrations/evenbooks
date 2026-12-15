import { describe, expect, it } from 'vitest';
import { homeCents, rateFromNumber, rateParts } from './fx';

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
