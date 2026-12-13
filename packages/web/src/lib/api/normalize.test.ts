import { describe, expect, it } from 'vitest';
import { bool, camelize, centsToNumber, toCents } from './normalize';

describe('wire normalisation', () => {
  it('camelises keys deeply, including digit suffixes', () => {
    expect(
      camelize({ display_name: 'A', billing_address1: 'x', entries: [{ item_id: 1, tax_rate_id: null }] }),
    ).toEqual({ displayName: 'A', billingAddress1: 'x', entries: [{ itemId: 1, taxRateId: null }] });
  });

  it('converts decimals to cents without float drift, half away from zero', () => {
    expect(toCents(1.005)).toBe(101);
    expect(toCents(1700)).toBe(170_000);
    expect(toCents('12.345')).toBe(1_235);
    expect(toCents(-2.005)).toBe(-201);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(null)).toBe(0);
  });

  it('converts cents back to a 2-decimal number and reads MySQL booleans', () => {
    expect(centsToNumber(250_050)).toBe(2500.5);
    expect(centsToNumber(1)).toBe(0.01);
    expect([bool(1), bool(0), bool(true), bool(null)]).toEqual([true, false, true, false]);
  });
});
