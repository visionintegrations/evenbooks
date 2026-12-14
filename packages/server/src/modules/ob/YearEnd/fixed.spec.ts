import { fromMilli, milliToString, toMilli } from './fixed';

describe('fixed (thousandths)', () => {
  it('parses decimal strings and numbers without float arithmetic', () => {
    expect(toMilli('1234.567')).toBe(1234567n);
    expect(toMilli('-0.5')).toBe(-500n);
    expect(toMilli('10')).toBe(10000n);
    expect(toMilli(0.1)).toBe(100n);
    expect(toMilli(0.3)).toBe(300n);
    expect(toMilli(null)).toBe(0n);
    expect(toMilli(undefined)).toBe(0n);
    expect(toMilli('')).toBe(0n);
    expect(toMilli('1.2345')).toBe(1235n); // rounds half away from zero at the 4th place
    expect(toMilli('-1.2345')).toBe(-1235n);
  });

  it('sums exactly where floats drift', () => {
    const total = [0.1, 0.2, 0.3].map(toMilli).reduce((a, b) => a + b, 0n);
    expect(milliToString(total)).toBe('0.600');
    expect(fromMilli(total)).toBe(0.6);
  });

  it('formats negatives and zero', () => {
    expect(milliToString(-1500n)).toBe('-1.500');
    expect(milliToString(0n)).toBe('0.000');
    expect(milliToString(5n)).toBe('0.005');
  });
});
