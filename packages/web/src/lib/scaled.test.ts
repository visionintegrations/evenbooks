import { describe, expect, it } from 'vitest';
import {
  deductionCents,
  formatMiles,
  formatRatePerMile,
  milesInputText,
  milesWire,
  parseScaled,
  ratePerMileInputText,
  ratePerMileWire,
} from './scaled';

describe('exact scaled decimals', () => {
  it('parses text and engine numbers digit by digit', () => {
    expect(parseScaled('120.5', 2)).toBe(12050);
    expect(parseScaled('1,250', 2)).toBe(125000);
    expect(parseScaled(0.7055, 4)).toBe(7055);
    expect(parseScaled('0.70000', 4)).toBe(7000);
    expect(parseScaled('.5', 2)).toBe(50);
    // 0.1 + 0.2 style float noise never appears: each digit is read as text.
    expect(parseScaled('0.29', 2)).toBe(29);
    expect(parseScaled(1.15, 2)).toBe(115);
  });

  it('refuses more decimals than the scale instead of rounding, and junk', () => {
    expect(parseScaled('12.345', 2)).toBeNull();
    expect(parseScaled('0.70555', 4)).toBeNull();
    expect(parseScaled('-1', 2)).toBeNull();
    expect(parseScaled(-1, 2)).toBeNull();
    expect(parseScaled('abc', 2)).toBeNull();
    expect(parseScaled('', 2)).toBeNull();
    expect(parseScaled('.', 2)).toBeNull();
    expect(parseScaled(1e-7, 4)).toBeNull();
    expect(parseScaled(null, 2)).toBeNull();
  });

  it('formats for display, inputs and the wire', () => {
    expect(formatMiles(123456)).toBe('1,234.56');
    expect(formatMiles(4000)).toBe('40.00');
    expect(milesInputText(12050)).toBe('120.5');
    expect(milesInputText(4000)).toBe('40');
    expect(milesWire(12050)).toBe('120.50');
    expect(formatRatePerMile(7000)).toBe('0.70');
    expect(formatRatePerMile(6550)).toBe('0.655');
    expect(formatRatePerMile(7055)).toBe('0.7055');
    expect(ratePerMileInputText(7055)).toBe('0.7055');
    expect(ratePerMileInputText(null)).toBe('');
    expect(ratePerMileWire(7000)).toBe('0.7000');
    expect(ratePerMileWire(7055)).toBe('0.7055');
  });

  it('works out a deduction in cents, half up per trip', () => {
    // 120 mi × 0.70 = 84.00 (design worked example)
    expect(deductionCents(12000, 7000)).toBe(8400);
    // 35.5 × 0.725 = 25.7375 → 25.74; 18.25 × 0.70 = 12.775 → 12.78
    expect(deductionCents(3550, 7250)).toBe(2574);
    expect(deductionCents(1825, 7000)).toBe(1278);
    // 0.01 × 0.0001 = 0.000001 → 0.00
    expect(deductionCents(1, 1)).toBe(0);
    // Large values stay exact (no float product).
    expect(deductionCents(9_999_999_999, 9_999_999)).toBe(
      Number((9_999_999_999n * 9_999_999n + 5_000n) / 10_000n),
    );
  });
});
