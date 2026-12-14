import { describe, expect, it } from 'vitest';
import { centsToMills, formatRate, millsToNumber, parseRate, rateInputText, toMills } from './rate';

describe('rates in thousandths', () => {
  it('reads engine DECIMAL(13,3) values exactly', () => {
    expect(toMills(27.385)).toBe(27_385);
    expect(toMills('27.385')).toBe(27_385);
    expect(toMills('12.345')).toBe(12_345);
    expect(toMills(1.005)).toBe(1_005);
    expect(toMills(65)).toBe(65_000);
    expect(toMills('0.000')).toBe(0);
    expect(toMills(null)).toBeNull();
    expect(toMills(undefined)).toBeNull();
  });

  it('writes them back unchanged', () => {
    expect(millsToNumber(27_385)).toBe(27.385);
    expect(millsToNumber(12_345)).toBe(12.345);
    expect(millsToNumber(65_000)).toBe(65);
    expect(millsToNumber(5)).toBe(0.005);
    expect(millsToNumber(toMills(27.385)!)).toBe(27.385);
  });

  it('parses typed rates with up to three decimals', () => {
    expect(parseRate('27.385')).toBe(27_385);
    expect(parseRate('$1,250.5')).toBe(1_250_500);
    expect(parseRate('80')).toBe(80_000);
    expect(parseRate('.125')).toBe(125);
    expect(parseRate('')).toBeNull();
    expect(parseRate('abc')).toBeNull();
    expect(parseRate('-5')).toBeNull();
    expect(parseRate('1.2345')).toBeNull();
  });

  it('shows two decimals, or three when the third is not zero', () => {
    expect(formatRate(27_385)).toBe('27.385');
    expect(formatRate(65_000)).toBe('65.00');
    expect(formatRate(1_250_500)).toBe('1,250.50');
    expect(rateInputText(1_250_500)).toBe('1250.50');
    expect(rateInputText(12_345)).toBe('12.345');
    expect(rateInputText(null)).toBe('');
  });

  it('converts cents (item prices) to thousandths', () => {
    expect(centsToMills(6_500)).toBe(65_000);
  });
});
